/** Language config (client-safe). Fonts are loaded in app/fonts.ts. */
import type { ScriptCode } from "./text";

export interface LanguageConfig {
  code: string;
  label: string;
  /** Default script; Hinglish is per series (Latn or Deva). */
  script: Exclude<ScriptCode, "Mixed">;
  font: string;
  /** TTS voices available in Prompt 13/14. */
  tts: boolean;
  /** BCP-47 tag for the lang attribute. */
  bcp47: string;
}

export const LANGUAGES: readonly LanguageConfig[] = [
  { code: "hi", label: "Hindi", script: "Deva", font: "Noto Sans Devanagari", tts: true, bcp47: "hi" },
  { code: "hinglish", label: "Hinglish", script: "Latn", font: "Noto Sans", tts: true, bcp47: "hi-Latn" },
  { code: "en-IN", label: "Indian English", script: "Latn", font: "Noto Sans", tts: true, bcp47: "en-IN" },
  { code: "ta", label: "Tamil", script: "Taml", font: "Noto Sans Tamil", tts: true, bcp47: "ta" },
  { code: "te", label: "Telugu", script: "Telu", font: "Noto Sans Telugu", tts: true, bcp47: "te" },
  { code: "kn", label: "Kannada", script: "Knda", font: "Noto Sans Kannada", tts: true, bcp47: "kn" },
  { code: "bn", label: "Bengali", script: "Beng", font: "Noto Sans Bengali", tts: true, bcp47: "bn" },
  { code: "mr", label: "Marathi", script: "Deva", font: "Noto Sans Devanagari", tts: true, bcp47: "mr" },
  { code: "ml", label: "Malayalam", script: "Mlym", font: "Noto Sans Malayalam", tts: true, bcp47: "ml" },
  { code: "gu", label: "Gujarati", script: "Gujr", font: "Noto Sans Gujarati", tts: true, bcp47: "gu" },
  { code: "pa", label: "Punjabi", script: "Guru", font: "Noto Sans Gurmukhi", tts: true, bcp47: "pa" },
  { code: "od", label: "Odia", script: "Orya", font: "Noto Sans Oriya", tts: true, bcp47: "or" },
];

export const SCRIPT_NAMES: Record<string, string> = {
  Deva: "Devanagari",
  Latn: "Roman (Latin)",
  Taml: "Tamil",
  Telu: "Telugu",
  Knda: "Kannada",
  Beng: "Bengali",
  Mlym: "Malayalam",
  Gujr: "Gujarati",
  Guru: "Gurmukhi",
  Orya: "Odia",
};

export function languageConfig(code: string): LanguageConfig {
  return LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0];
}

/** Script a series writes dialogue in. */
export function scriptForSeries(language: string, scriptSystem?: string | null): Exclude<ScriptCode, "Mixed"> {
  if (language === "hinglish" && (scriptSystem === "Deva" || scriptSystem === "Latn")) return scriptSystem;
  return languageConfig(language).script;
}

/**
 * Speaking rate in graphemes per second. A neutral default until TTS durations calibrate it
 * (Prompt 14 writes measured averages into workspace settings.speech_rates).
 */
export const DEFAULT_CHARS_PER_SECOND = 14;

export function charsPerSecond(language: string, speechRates?: Record<string, number> | null): number {
  const v = speechRates?.[language];
  return typeof v === "number" && v > 2 && v < 40 ? v : DEFAULT_CHARS_PER_SECOND;
}

/** Languages whose drafts get the colloquial register pass (Sarvam route). */
export const REGISTER_PASS_LANGUAGES = ["ta", "te", "kn", "ml", "bn", "mr"];

/** Sarvam language codes (translate / transliterate / TTS). Hinglish uses Hindi. */
export function sarvamCode(language: string): string {
  const map: Record<string, string> = { hi: "hi-IN", hinglish: "hi-IN", "en-IN": "en-IN", en: "en-IN", ta: "ta-IN", te: "te-IN", kn: "kn-IN", bn: "bn-IN", mr: "mr-IN", ml: "ml-IN", gu: "gu-IN", pa: "pa-IN", od: "od-IN" };
  return map[language] ?? "hi-IN";
}

/** Languages a series can be localized into (Hinglish is a writing register, not a target). */
export const LOCALIZATION_TARGETS = LANGUAGES.filter((l) => l.code !== "hinglish").map((l) => l.code);

/** Subtitle line limit in graphemes: 42 for Latin, 36 by default for Indic scripts. */
export function subtitleLineLimit(script: string, overrides?: Record<string, number> | null): number {
  const v = overrides?.[script];
  if (typeof v === "number" && v >= 10 && v <= 80) return v;
  return script === "Latn" ? 42 : 36;
}

/** Reading-speed cap for subtitles in graphemes per second. */
export function readingSpeedCap(language: string, overrides?: Record<string, number> | null): number {
  const v = overrides?.[language];
  if (typeof v === "number" && v >= 5 && v <= 40) return v;
  return language === "en-IN" ? 20 : 17;
}
