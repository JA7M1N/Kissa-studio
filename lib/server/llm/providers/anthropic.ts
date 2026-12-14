import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import type { GenerateResult, LLMProvider, ProviderRequest } from "../types";
import { LLM_TIMEOUT_MS } from "../retry";
import { structuredVia } from "./base";

/**
 * Anthropic Messages API. Notes for the Claude 5 family (Opus 5.5 etc.):
 * - sampling params (temperature/top_p) are rejected, so temperature is never sent;
 * - thinking is adaptive and always on; depth is controlled by output_config.effort;
 * - structured output uses output_config.format (json_schema).
 * The SDK retries 429/5xx twice with backoff (maxRetries: 2) and we set a 120 s timeout.
 */
export function anthropicProvider(apiKey: string, opts: { effort?: "low" | "medium" | "high" } = {}): LLMProvider {
  const client = new Anthropic({ apiKey, timeout: LLM_TIMEOUT_MS, maxRetries: 2 });

  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    const started = Date.now();
    const res = await client.messages.create({
      model: req.model,
      max_tokens: req.maxTokens,
      ...(req.system ? { system: req.system } : {}),
      messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
      output_config: {
        effort: opts.effort ?? "medium",
        ...(req.jsonMode && req.jsonSchema ? { format: { type: "json_schema", schema: req.jsonSchema } } : {}),
      },
    });
    if (res.stop_reason === "refusal") {
      throw Object.assign(new Error("Model declined the request (refusal)"), { status: 422 });
    }
    const text = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    return {
      text,
      inputTokens: res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0),
      outputTokens: res.usage.output_tokens,
      provider: "anthropic",
      model: res.model ?? req.model,
      latencyMs: Date.now() - started,
    };
  }

  return {
    id: "anthropic",
    generate,
    generateStructured: <T>(req: ProviderRequest, schema: z.ZodType<T>) => structuredVia(generate, req, schema),
  };
}
