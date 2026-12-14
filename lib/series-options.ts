/** Series languages, register controls and content rules (client-safe). */
import { z } from "zod";
import { GENRE_KEYS, TROPE_KEYS } from "./tropes";

export const CORE_LANGUAGES = ["hi", "hinglish", "en-IN"] as const;
/** Behind workspace flag 'regional_v1'. */
export const REGIONAL_LANGUAGES = ["ta", "te", "kn", "bn", "mr"] as const;
export const SERIES_LANGUAGES = [...CORE_LANGUAGES, ...REGIONAL_LANGUAGES] as const;
export type SeriesLanguage = (typeof SERIES_LANGUAGES)[number];

export const LANGUAGE_LABELS: Record<string, string> = {
  hi: "Hindi",
  hinglish: "Hinglish",
  "en-IN": "Indian English",
  ta: "Tamil",
  te: "Telugu",
  kn: "Kannada",
  bn: "Bengali",
  mr: "Marathi",
  ml: "Malayalam",
  gu: "Gujarati",
  pa: "Punjabi",
  od: "Odia",
};

/** Default script system per language (ISO 15924). Hinglish lets the user pick Latn or Deva. */
export const DEFAULT_SCRIPT: Record<string, string> = {
  hi: "Deva",
  hinglish: "Latn",
  "en-IN": "Latn",
  ta: "Taml",
  te: "Telu",
  kn: "Knda",
  bn: "Beng",
  mr: "Deva",
  ml: "Mlym",
  gu: "Gujr",
  pa: "Guru",
  od: "Orya",
};

export const FORMALITY = ["formal", "everyday", "street"] as const;
export const SETTINGS = ["metro", "small-town", "rural"] as const;
export const GENERATIONS = ["genz", "millennial", "older"] as const;
export const PROFANITY = ["none", "mild", "platform"] as const;
export const DIALECTS = ["none", "bhojpuri", "haryanvi", "rajasthani"] as const;

export const CONTENT_RULES = [
  { key: "brand_safe", label: "Brand-safe" },
  { key: "no_sexual_content", label: "No sexual content" },
  { key: "no_violence_against_women_hook", label: "No violence against women as a hook" },
  { key: "no_real_person_references", label: "No real-person references" },
] as const;
export type ContentRuleKey = (typeof CONTENT_RULES)[number]["key"];
const CONTENT_RULE_KEYS = CONTENT_RULES.map((r) => r.key) as [ContentRuleKey, ...ContentRuleKey[]];

export const registerSchema = z.object({
  formality: z.enum(FORMALITY).default("everyday"),
  setting: z.enum(SETTINGS).default("metro"),
  generation: z.enum(GENERATIONS).default("millennial"),
  code_mix_pct: z.number().int().min(0).max(100).default(30),
  profanity: z.enum(PROFANITY).default("none"),
  dialect: z.enum(DIALECTS).default("none"),
});
export type Register = z.infer<typeof registerSchema>;

export const createSeriesInput = z
  .object({
    title: z.string().trim().max(120).optional().transform((v) => v || undefined),
    concept: z.string().trim().min(10, "Describe the concept in at least a sentence").max(4000),
    genre: z.enum(GENRE_KEYS),
    tropes: z.array(z.string().refine((t) => TROPE_KEYS.includes(t), "Unknown trope")).max(6).default([]),
    language: z.enum(SERIES_LANGUAGES),
    script_system: z.enum(["Latn", "Deva"]).optional(),
    register: registerSchema.default(registerSchema.parse({})),
    platform_profile_id: z.uuid().optional().nullable(),
    content_rules: z.array(z.enum(CONTENT_RULE_KEYS)).default([]),
    adapt_from: z.string().trim().max(300).optional().transform((v) => v || undefined),
  })
  .refine((v) => v.register.dialect === "none" || v.language === "hi", {
    message: "Dialect registers are only available for Hindi",
    path: ["register", "dialect"],
  });
export type CreateSeriesInput = z.infer<typeof createSeriesInput>;

/** Plain-English register line for prompts. */
export function describeRegister(language: string, r: Partial<Register>, scriptSystem?: string | null): string {
  const parts: string[] = [];
  parts.push(`${r.formality ?? "everyday"} formality`);
  parts.push(`${r.setting ?? "metro"} setting`);
  const gen = { genz: "Gen Z", millennial: "millennial", older: "older generation" }[r.generation ?? "millennial"];
  parts.push(`${gen} speakers`);
  if (language === "hinglish" || language === "hi") {
    parts.push(`about ${r.code_mix_pct ?? 30}% English words mixed in`);
  }
  if (language === "hinglish") parts.push(scriptSystem === "Deva" ? "written in Devanagari" : "written in Roman script");
  if (r.dialect && r.dialect !== "none") parts.push(`${r.dialect[0].toUpperCase()}${r.dialect.slice(1)} dialect flavour`);
  const prof = { none: "no profanity", mild: "mild profanity only", platform: "profanity up to the platform's limit" }[
    r.profanity ?? "none"
  ];
  parts.push(prof);
  return parts.join(", ");
}

export function describeContentRules(rules: readonly string[] | undefined): string {
  if (!rules || rules.length === 0) return "standard platform guidelines";
  return rules.map((k) => CONTENT_RULES.find((r) => r.key === k)?.label ?? k).join("; ");
}
