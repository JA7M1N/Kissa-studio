import { sarvamCode } from "@/lib/languages";
import type { CloneInput, SynthesizeInput, SynthesizeResult, TTSProvider, VendorVoice } from "./types";
import { TtsHttpError } from "./types";
import { wavInfo } from "./wav";

const BASE = "https://api.sarvam.ai";
type FetchFn = typeof fetch;

/** Bulbul v3 speakers (docs.sarvam.ai, models/bulbul, checked 2026-12-23). Every speaker covers all 11 languages. */
export const BULBUL_V3_SPEAKERS = [
  "shubh", "aditya", "ritu", "priya", "neha", "rahul", "pooja", "rohan", "simran", "kavya", "amit", "dev", "ishita",
  "shreya", "ratan", "varun", "manan", "sumit", "roopa", "kabir", "aayan", "ashutosh", "advait", "anand", "tanya",
  "tarun", "sunny", "mani", "gokul", "vijay", "shruti", "suhani", "mohit", "kavitha", "rehan", "soham", "rupali",
] as const;

export const SARVAM_TTS_LANGUAGES = ["hi", "hinglish", "en-IN", "bn", "ta", "te", "kn", "ml", "mr", "gu", "pa", "od"] as const;
const REST_MAX_CHARS = 2500;
const CLONE_MAX_CHARS = 1000;

/**
 * Sarvam Bulbul TTS: POST /text-to-speech {text, language_code, model, speaker, pace,
 * pitch, speech_sample_rate, output_audio_codec} -> {audios: [base64]}. Cloned voices
 * (ids 'svc-…') go through POST /voices/clone (multipart) -> {audio_b64}.
 */
export function sarvamTts(apiKey: string, fetchFn: FetchFn = fetch): TTSProvider {
  async function call(path: string, init: RequestInit) {
    const res = await fetchFn(`${BASE}${path}`, { ...init, headers: { "api-subscription-key": apiKey, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new TtsHttpError(`Sarvam ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`, res.status, "sarvam");
    return res.json() as Promise<Record<string, unknown>>;
  }

  return {
    id: "sarvam",
    defaultModel: "bulbul:v3",
    languages: SARVAM_TTS_LANGUAGES,
    async listVoices(language): Promise<VendorVoice[]> {
      if (!(SARVAM_TTS_LANGUAGES as readonly string[]).includes(language)) return [];
      return BULBUL_V3_SPEAKERS.map((sp) => ({ provider: "sarvam", provider_voice_id: sp, display_name: `${sp[0].toUpperCase()}${sp.slice(1)} (Bulbul v3)`, language }));
    },
    async synthesize(input: SynthesizeInput): Promise<SynthesizeResult> {
      const chars = [...input.text].length;
      const pace = Math.min(2, Math.max(0.5, input.pace ?? 1));
      let b64: string;
      let model: string;
      if (input.voiceId.startsWith("svc-")) {
        if (input.text.length > CLONE_MAX_CHARS) throw new TtsHttpError(`Text over ${CLONE_MAX_CHARS} characters`, 400, "sarvam");
        model = "voice-clone";
        const form = new FormData();
        form.set("voice_id", input.voiceId);
        form.set("text", input.text);
        form.set("language_code", sarvamCode(input.language));
        form.set("output_audio_codec", "wav");
        form.set("speech_sample_rate", String(input.sampleRate));
        form.set("pace", String(pace));
        const out = await call("/voices/clone", { method: "POST", body: form });
        b64 = String(out.audio_b64 ?? out.audio ?? "");
      } else {
        if (input.text.length > REST_MAX_CHARS) throw new TtsHttpError(`Text over ${REST_MAX_CHARS} characters`, 400, "sarvam");
        model = input.model ?? (input.voiceId.includes("_") ? "bulbul:v4-flash" : "bulbul:v3");
        const out = await call("/text-to-speech", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: input.text,
            language_code: sarvamCode(input.language),
            model,
            speaker: input.voiceId,
            pace,
            pitch: Math.max(-0.5, Math.min(0.5, (input.pitch ?? 0) * 0.5)),
            speech_sample_rate: input.sampleRate,
            output_audio_codec: "wav",
          }),
        });
        b64 = ((out.audios as string[] | undefined) ?? [])[0] ?? "";
      }
      if (!b64) throw new TtsHttpError("Sarvam returned no audio", 502, "sarvam");
      const audio = Buffer.from(b64, "base64");
      return { audio, durationMs: wavInfo(audio).durationMs, chars, model };
    },
    async cloneVoice(input: CloneInput) {
      const form = new FormData();
      form.set("file", new Blob([new Uint8Array(input.audio)], { type: input.mime }), input.filename);
      form.set("name", input.name.slice(0, 100));
      form.set("language", sarvamCode(input.language));
      const out = await call("/voices/create", { method: "POST", body: form });
      const id = (out.data as { voice_id?: string } | undefined)?.voice_id;
      if (!id) throw new TtsHttpError("Sarvam returned no voice id", 502, "sarvam");
      return { voiceId: id, model: "voice-clone" };
    },
  };
}
