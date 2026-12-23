import "server-only";
import { currentSeriesId } from "../cost-context";
import type { z } from "zod";
import type { WorkspaceSettings } from "@/db/schema";
import { nfc } from "@/lib/text";
import { AppError } from "../errors";
import { costPaise, type PriceRow } from "./pricing";
import { SchemaValidationError } from "./providers/base";
import { resolveRoute } from "./routing";
import type { GenerateRequest, GenerateResult, LLMProvider, ProviderId, Route } from "./types";

export const DEFAULT_MONTHLY_BUDGET_PAISE = 200_000; // ₹2,000 (trial)

export interface LlmCallLog {
  workspace_id: string;
  user_id: string | null;
  feature: string;
  provider: string;
  model: string;
  prompt_id: string | null;
  prompt_version: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_paise: number;
  latency_ms: number;
  status: "ok" | "error" | "fallback";
  error: string | null;
  series_id?: string | null;
}

/** Persistence the gateway needs. The default implementation is Postgres (store.ts). */
export interface UsageStore {
  settings(workspaceId: string): Promise<Pick<WorkspaceSettings, "routing" | "monthly_llm_budget_paise">>;
  monthToDateCostPaise(workspaceId: string, now: Date): Promise<number>;
  log(row: LlmCallLog): Promise<void>;
}

export interface GatewayDeps {
  providers: Partial<Record<ProviderId, LLMProvider>>;
  store: UsageStore;
  pricing: () => PriceRow[];
  now?: () => Date;
  onError?: (err: unknown, ctx: Record<string, unknown>) => void;
}

/** NFC-normalise every string in a JSON-like value. */
export function deepNfc<T>(value: T): T {
  if (typeof value === "string") return nfc(value) as T;
  if (Array.isArray(value)) return value.map(deepNfc) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deepNfc(v)])) as T;
  }
  return value;
}

function errorMessage(err: unknown): string {
  if (err instanceof SchemaValidationError) return `schema_invalid: ${err.issues.slice(0, 5).join("; ")}`;
  const e = err as { status?: number; message?: string };
  return `${e?.status ? `${e.status} ` : ""}${e?.message ?? String(err)}`.slice(0, 1000);
}

export function createGateway(deps: GatewayDeps) {
  const now = deps.now ?? (() => new Date());
  const available = new Set(Object.keys(deps.providers) as ProviderId[]);

  async function prepare(req: Pick<GenerateRequest, "workspaceId" | "feature" | "language" | "avoidProviders">): Promise<Route[]> {
    const settings = await deps.store.settings(req.workspaceId);
    const budget = settings.monthly_llm_budget_paise ?? DEFAULT_MONTHLY_BUDGET_PAISE;
    const spent = await deps.store.monthToDateCostPaise(req.workspaceId, now());
    if (spent >= budget) {
      throw new AppError(
        "LLM_BUDGET_EXCEEDED",
        `This workspace has used its AI budget for the month (₹${(spent / 100).toFixed(2)} of ₹${(budget / 100).toFixed(2)}). An admin can raise it in settings.`,
      );
    }
    let routes = resolveRoute(req.feature, req.language, settings, available);
    if (req.avoidProviders?.length) {
      const avoid = new Set(req.avoidProviders);
      routes = [...routes.filter((r) => !avoid.has(r.provider)), ...routes.filter((r) => avoid.has(r.provider))];
    }
    if (routes.length === 0) {
      throw new AppError("LLM_ALL_ROUTES_FAILED", `No configured provider can serve ${req.feature}`);
    }
    return routes;
  }

  async function log(
    req: GenerateRequest,
    route: Route,
    status: LlmCallLog["status"],
    result: Partial<GenerateResult> | undefined,
    error: unknown,
    startedAt: number,
  ) {
    const inputTokens = result?.inputTokens ?? 0;
    const outputTokens = result?.outputTokens ?? 0;
    const model = result?.model ?? route.model;
    try {
      await deps.store.log({
        workspace_id: req.workspaceId,
        user_id: req.userId ?? null,
        feature: req.feature,
        provider: route.provider,
        model,
        prompt_id: req.promptId,
        prompt_version: req.promptVersion,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        cost_paise: costPaise(deps.pricing(), route.provider, model, inputTokens, outputTokens),
        latency_ms: result?.latencyMs ?? Date.now() - startedAt,
        status,
        error: error ? errorMessage(error) : null,
        series_id: req.seriesId ?? currentSeriesId(),
      });
    } catch (err) {
      deps.onError?.(err, { where: "llm_calls.log" });
    }
  }

  /** Plain text generation with routing, fallback, budget cap and logging. */
  async function generate(req: GenerateRequest): Promise<GenerateResult> {
    const routes = await prepare(req);
    let lastErr: unknown;
    for (let i = 0; i < routes.length; i++) {
      const route = routes[i];
      const started = Date.now();
      try {
        const res = await deps.providers[route.provider]!.generate({ ...req, model: route.model });
        const out = { ...res, text: nfc(res.text) };
        await log(req, route, "ok", out, null, started);
        return out;
      } catch (err) {
        lastErr = err;
        await log(req, route, i < routes.length - 1 ? "fallback" : "error", undefined, err, started);
      }
    }
    throw new AppError("LLM_ALL_ROUTES_FAILED", `All models failed for ${req.feature}: ${errorMessage(lastErr)}`);
  }

  /**
   * Structured generation. Per route: try once; on schema failure retry once with a
   * "fix your JSON" message; then fall back to the next route. Every attempt is logged.
   */
  async function generateStructured<T>(
    req: GenerateRequest,
    schema: z.ZodType<T>,
  ): Promise<{ data: T; raw: GenerateResult }> {
    const routes = await prepare(req);
    let lastErr: unknown;
    for (let i = 0; i < routes.length; i++) {
      const route = routes[i];
      const provider = deps.providers[route.provider]!;
      const isLastRoute = i === routes.length - 1;
      let messages = req.messages;
      for (let attempt = 0; attempt < 2; attempt++) {
        const started = Date.now();
        try {
          const { data, raw } = await provider.generateStructured({ ...req, messages, model: route.model }, schema);
          await log(req, route, "ok", raw, null, started);
          return { data: deepNfc(data), raw };
        } catch (err) {
          lastErr = err;
          const bad = err instanceof SchemaValidationError ? err : undefined;
          const willRetry = attempt === 0 && !!bad;
          await log(req, route, willRetry || !isLastRoute ? "fallback" : "error", bad?.raw, err, started);
          if (!willRetry) break;
          messages = [
            ...req.messages,
            { role: "assistant", content: bad.raw.text },
            {
              role: "user",
              content: `Your JSON did not match the schema (${bad.issues.slice(0, 10).join("; ")}). Fix your JSON to match this schema and reply with the JSON only.`,
            },
          ];
        }
      }
    }
    if (lastErr instanceof SchemaValidationError) {
      throw new AppError("LLM_SCHEMA_INVALID", `No model returned valid output for ${req.feature}`);
    }
    throw new AppError("LLM_ALL_ROUTES_FAILED", `All models failed for ${req.feature}: ${errorMessage(lastErr)}`);
  }

  /** Embeddings (feature embed.style). Budget-checked and logged like any other call. */
  async function embed(
    texts: string[],
    ctx: { workspaceId: string; userId?: string },
  ): Promise<number[][]> {
    const req: GenerateRequest = {
      feature: "embed.style",
      messages: [],
      maxTokens: 0,
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      promptId: "embed.style",
      promptVersion: "n/a",
    };
    const routes = await prepare(req);
    let lastErr: unknown;
    for (let i = 0; i < routes.length; i++) {
      const route = routes[i];
      const provider = deps.providers[route.provider]!;
      const started = Date.now();
      if (!provider.embed) continue;
      try {
        const { vectors, inputTokens } = await provider.embed(texts.map(nfc), route.model);
        await log(req, route, "ok", { inputTokens, outputTokens: 0, model: route.model, latencyMs: Date.now() - started }, null, started);
        return vectors;
      } catch (err) {
        lastErr = err;
        await log(req, route, i < routes.length - 1 ? "fallback" : "error", undefined, err, started);
      }
    }
    throw new AppError("LLM_ALL_ROUTES_FAILED", `Embedding failed: ${errorMessage(lastErr)}`);
  }

  return { generate, generateStructured, embed };
}

export type Gateway = ReturnType<typeof createGateway>;
