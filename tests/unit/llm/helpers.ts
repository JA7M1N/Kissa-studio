import type { z } from "zod";
import { structuredVia } from "@/lib/server/llm/providers/base";
import type { LlmCallLog, UsageStore } from "@/lib/server/llm/gateway";
import type { GenerateResult, LLMProvider, ProviderId, ProviderRequest } from "@/lib/server/llm/types";
import type { WorkspaceSettings } from "@/db/schema";

/** A scripted provider: each call shifts the next response (string or Error). */
export function mockProvider(id: ProviderId, script: (string | Error)[]) {
  const calls: ProviderRequest[] = [];
  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    calls.push(req);
    const next = script.length > 1 ? script.shift()! : script[0];
    if (next instanceof Error) throw next;
    return { text: next, inputTokens: 1000, outputTokens: 500, provider: id, model: req.model, latencyMs: 5 };
  }
  const provider: LLMProvider = {
    id,
    generate,
    generateStructured: <T>(req: ProviderRequest, schema: z.ZodType<T>) => structuredVia(generate, req, schema),
    embed: async (texts) => ({ vectors: texts.map(() => Array(1536).fill(0)), inputTokens: 10 }),
  };
  return { provider, calls };
}

export function memoryStore(settings: WorkspaceSettings = {}, spent = 0) {
  const rows: LlmCallLog[] = [];
  const store: UsageStore = {
    settings: async () => settings,
    monthToDateCostPaise: async () => spent + rows.reduce((a, r) => a + r.cost_paise, 0),
    log: async (r) => {
      rows.push(r);
    },
  };
  return { store, rows };
}

export const baseReq = {
  messages: [{ role: "user" as const, content: "hi" }],
  maxTokens: 100,
  workspaceId: "00000000-0000-0000-0000-000000000001",
  promptId: "test",
  promptVersion: "v1",
};
