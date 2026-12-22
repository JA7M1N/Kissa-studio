import "server-only";
import type { z } from "zod";
import type { GenerateResult, LLMProvider, ProviderRequest } from "../types";
import { LLM_TIMEOUT_MS, ProviderHttpError, withRetry } from "../retry";
import { jsonInstruction, structuredVia } from "./base";

const BASE_URL = "https://api.sarvam.ai";

type FetchFn = typeof fetch;

/**
 * Sarvam chat completions (OpenAI-compatible, POST /v1/chat/completions, header
 * api-subscription-key). Models: sarvam-105b (128K ctx), sarvam-105b-conversations (32K).
 * Also exposes translate() for the localization desk (Phase C).
 */
export interface SarvamTranslateInput {
  text: string;
  source: string;
  target: string;
  speakerGender?: "Male" | "Female";
  mode?: "formal" | "modern-colloquial" | "classic-colloquial" | "code-mixed";
  outputScript?: "roman" | "fully-native" | "spoken-form-in-native" | null;
}

export function sarvamProvider(apiKey: string, fetchFn: FetchFn = fetch): LLMProvider & {
  translate(input: SarvamTranslateInput): Promise<string>;
  transliterate(input: { text: string; source: string; target: string }): Promise<string>;
} {
  async function post<T>(path: string, body: unknown): Promise<T> {
    return withRetry(
      async () => {
        const res = await fetchFn(`${BASE_URL}${path}`, {
          method: "POST",
          headers: { "api-subscription-key": apiKey, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          throw new ProviderHttpError(`Sarvam ${res.status}: ${detail.slice(0, 300)}`, res.status, "sarvam");
        }
        return (await res.json()) as T;
      },
      { statusOf: (e) => (e instanceof ProviderHttpError ? e.status : undefined) },
    );
  }

  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    const started = Date.now();
    const system = (req.system ?? "") + jsonInstruction(req);
    const res = await post<{
      model?: string;
      choices: { message: { content: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    }>("/v1/chat/completions", {
      model: req.model,
      max_tokens: req.maxTokens,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      messages: [...(system ? [{ role: "system", content: system }] : []), ...req.messages],
      ...(req.jsonMode ? { response_format: { type: "json_object" } } : {}),
    });
    return {
      text: res.choices[0]?.message?.content ?? "",
      inputTokens: res.usage?.prompt_tokens ?? 0,
      outputTokens: res.usage?.completion_tokens ?? 0,
      provider: "sarvam",
      model: res.model ?? req.model,
      latencyMs: Date.now() - started,
    };
  }

  return {
    id: "sarvam",
    generate,
    generateStructured: <T>(req: ProviderRequest, schema: z.ZodType<T>) => structuredVia(generate, req, schema),
    /** POST /translate (mayura:v1: colloquial modes, speaker gender, output script; 1000 chars). */
    async translate({ text, source, target, speakerGender, mode, outputScript }) {
      const res = await post<{ translated_text: string }>("/translate", {
        input: text,
        source_language_code: source,
        target_language_code: target,
        model: "mayura:v1",
        mode: mode ?? "modern-colloquial",
        ...(speakerGender ? { speaker_gender: speakerGender } : {}),
        ...(outputScript ? { output_script: outputScript } : {}),
      });
      return res.translated_text;
    },
    /** POST /transliterate (Indic <-> en-IN; Indic-to-Indic goes through Roman). */
    async transliterate({ text, source, target }) {
      const res = await post<{ transliterated_text: string }>("/transliterate", {
        input: text,
        source_language_code: source,
        target_language_code: target,
      });
      return res.transliterated_text;
    },
  };
}
