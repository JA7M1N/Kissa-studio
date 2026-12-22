import type { SynthesizeInput, SynthesizeResult, TTSProvider } from "./types";
import { TtsHttpError } from "./types";
import { wavInfo } from "./wav";

type FetchFn = typeof fetch;

export const NAVANA_LANGUAGES = ["hi", "hinglish", "en-IN", "bn", "ta", "te", "kn", "ml", "mr", "gu"] as const;

/**
 * Navana Bodhi TTS (optional). Navana had no public TTS API reference on 2026-12-23, so
 * this adapter only runs when NAVANA_TTS_URL is set and expects JSON
 * {text, language, voice, sample_rate} -> WAV bytes. Confirm the contract with Navana and
 * adjust before turning it on; voices come from NAVANA_VOICES ("id:Name:lang,…").
 */
export function navanaTts(apiKey: string, cfg: { url?: string; voices?: string }, fetchFn: FetchFn = fetch): TTSProvider {
  const voices = (cfg.voices ?? "")
    .split(",")
    .map((v) => v.trim().split(":"))
    .filter((p) => p.length === 3);
  return {
    id: "navana",
    defaultModel: "bodhi-tts",
    languages: NAVANA_LANGUAGES,
    async listVoices(language) {
      return voices.filter(([, , l]) => l === language).map(([id, name]) => ({ provider: "navana" as const, provider_voice_id: id, display_name: `${name} (Bodhi)`, language }));
    },
    async synthesize(input: SynthesizeInput): Promise<SynthesizeResult> {
      if (!cfg.url) throw new TtsHttpError("Navana TTS is not configured (NAVANA_TTS_URL)", 501, "navana");
      const res = await fetchFn(cfg.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "audio/wav" },
        body: JSON.stringify({ text: input.text, language: input.language, voice: input.voiceId, sample_rate: input.sampleRate }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new TtsHttpError(`Navana ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`, res.status, "navana");
      const audio = Buffer.from(await res.arrayBuffer());
      return { audio, durationMs: wavInfo(audio).durationMs, chars: [...input.text].length, model: "bodhi-tts" };
    },
  };
}
