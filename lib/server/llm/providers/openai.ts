import "server-only";
import OpenAI from "openai";
import type { z } from "zod";
import type { GenerateResult, LLMProvider, ProviderRequest } from "../types";
import { LLM_TIMEOUT_MS } from "../retry";
import { jsonInstruction, structuredVia } from "./base";

/** OpenAI Chat Completions with native json_schema structured outputs. */
export function openaiProvider(apiKey: string): LLMProvider {
  const client = new OpenAI({ apiKey, timeout: LLM_TIMEOUT_MS, maxRetries: 2 });

  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    const started = Date.now();
    const strictSchema = req.jsonMode && req.jsonSchema;
    const res = await client.chat.completions.create({
      model: req.model,
      max_completion_tokens: req.maxTokens,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      messages: [
        ...(req.system || req.jsonMode
          ? [{ role: "system" as const, content: (req.system ?? "") + (strictSchema ? "" : jsonInstruction(req)) }]
          : []),
        ...req.messages.map((m) => ({ role: m.role, content: m.content })),
      ],
      ...(strictSchema
        ? {
            response_format: {
              type: "json_schema" as const,
              json_schema: { name: req.feature.replace(/\W/g, "_"), schema: req.jsonSchema!, strict: false },
            },
          }
        : req.jsonMode
          ? { response_format: { type: "json_object" as const } }
          : {}),
    });
    return {
      text: res.choices[0]?.message?.content ?? "",
      inputTokens: res.usage?.prompt_tokens ?? 0,
      outputTokens: res.usage?.completion_tokens ?? 0,
      provider: "openai",
      model: res.model ?? req.model,
      latencyMs: Date.now() - started,
    };
  }

  return {
    id: "openai",
    generate,
    generateStructured: <T>(req: ProviderRequest, schema: z.ZodType<T>) => structuredVia(generate, req, schema),
    async embed(texts, model) {
      const res = await client.embeddings.create({ model, input: texts, dimensions: 1536 });
      return {
        vectors: res.data.sort((a, b) => a.index - b.index).map((d) => d.embedding),
        inputTokens: res.usage?.prompt_tokens ?? 0,
      };
    },
  };
}
