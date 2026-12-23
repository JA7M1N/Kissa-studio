import type { z } from "zod";

export const FEATURE_KEYS = [
  "bible.premise",
  "bible.characters",
  "bible.world_arc",
  "bible.twists",
  "bible.glossary",
  "bible.consistency",
  "beats.allocate",
  "beats.generate",
  "beats.score",
  "beats.fix",
  "script.draft",
  "script.register_pass",
  "script.continuity",
  "script.rewrite_selection",
  "eval.episode",
  "eval.series",
  "loc.translate",
  "loc.rephrase_fit",
  "hookcheck.public",
  "embed.style",
  "style.classify",
  "script.summary",
  "export.shotlist",
  "loc.voice_profile",
] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

export const PROVIDER_IDS = ["anthropic", "openai", "google", "sarvam"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GenerateRequest {
  feature: FeatureKey;
  messages: ChatMessage[];
  system?: string;
  maxTokens: number;
  /** Ignored by models that no longer accept sampling parameters (Claude 5 family). */
  temperature?: number;
  /** Ask for a JSON object. With `jsonSchema`, providers use native structured output. */
  jsonMode?: boolean;
  jsonSchema?: Record<string, unknown>;
  /** BCP-47-ish language of the content (hi, hinglish, ta, ...). Used for routing. */
  language?: string;
  workspaceId: string;
  userId?: string;
  promptId: string;
  promptVersion: string;
  /** Series this call is for (cost per series). Defaults to the job's series. */
  seriesId?: string;
  /**
   * Providers to try last (e.g. the family that drafted the script, so an evaluator
   * judges with a different model). They stay as fallbacks.
   */
  avoidProviders?: ProviderId[];
}

/** What a provider receives: the request plus the model chosen by the router. */
export interface ProviderRequest extends GenerateRequest {
  model: string;
}

export interface GenerateResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  provider: ProviderId;
  model: string;
  latencyMs: number;
}

export interface LLMProvider {
  id: ProviderId;
  generate(req: ProviderRequest): Promise<GenerateResult>;
  /** Provider-level structured call. The gateway adds retries, fallback and logging. */
  generateStructured<T>(
    req: ProviderRequest,
    schema: z.ZodType<T>,
  ): Promise<{ data: T; raw: GenerateResult }>;
  embed?(texts: string[], model: string): Promise<{ vectors: number[][]; inputTokens: number }>;
}

export interface Route {
  provider: ProviderId;
  model: string;
  when?: { languages?: string[] };
}
