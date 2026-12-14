import "server-only";
import { GoogleGenAI } from "@google/genai";
import type { z } from "zod";
import type { GenerateResult, LLMProvider, ProviderRequest } from "../types";
import { LLM_TIMEOUT_MS, ProviderHttpError, withRetry } from "../retry";
import { structuredVia } from "./base";

/** Google Gemini via @google/genai. JSON via responseMimeType + responseJsonSchema. */
export function googleProvider(apiKey: string): LLMProvider {
  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: LLM_TIMEOUT_MS } });

  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    const started = Date.now();
    const res = await withRetry(
      () =>
        ai.models.generateContent({
          model: req.model,
          contents: req.messages.map((m) => ({
            role: m.role === "assistant" ? "model" : "user",
            parts: [{ text: m.content }],
          })),
          config: {
            ...(req.system ? { systemInstruction: req.system } : {}),
            maxOutputTokens: req.maxTokens,
            ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
            ...(req.jsonMode ? { responseMimeType: "application/json" } : {}),
            ...(req.jsonMode && req.jsonSchema ? { responseJsonSchema: req.jsonSchema } : {}),
          },
        }),
      { statusOf: (e) => (e as { status?: number }).status },
    ).catch((e: { status?: number; message?: string }) => {
      throw new ProviderHttpError(e.message ?? "Gemini request failed", e.status, "google");
    });
    return {
      text: res.text ?? "",
      inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: (res.usageMetadata?.candidatesTokenCount ?? 0) + (res.usageMetadata?.thoughtsTokenCount ?? 0),
      provider: "google",
      model: res.modelVersion ?? req.model,
      latencyMs: Date.now() - started,
    };
  }

  return {
    id: "google",
    generate,
    generateStructured: <T>(req: ProviderRequest, schema: z.ZodType<T>) => structuredVia(generate, req, schema),
  };
}
