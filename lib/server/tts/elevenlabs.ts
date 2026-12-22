import { languageConfig } from "@/lib/languages";
import type { CloneInput, SynthesizeInput, SynthesizeResult, TTSProvider, VendorVoice } from "./types";
import { TtsHttpError } from "./types";
import { wavInfo } from "./wav";

const BASE = "https://api.elevenlabs.io";
type FetchFn = typeof fetch;

/** Multilingual v2 languages we use (Hindi, Tamil, English). Flash v2.5 adds no Indic ones we need. */
export const ELEVENLABS_LANGUAGES = ["hi", "hinglish", "en-IN", "ta"] as const;

/**
 * ElevenLabs (fallback). GET /v2/voices; POST /v1/text-to-speech/{voice_id}?output_format=wav_48000
 * {text, model_id, voice_settings{speed}} -> audio bytes; instant clone POST /v1/voices/add.
 * wav_48000 needs a Pro plan or above.
 */
export function elevenLabsTts(apiKey: string, fetchFn: FetchFn = fetch): TTSProvider {
  async function call(path: string, init: RequestInit) {
    const res = await fetchFn(`${BASE}${path}`, { ...init, headers: { "xi-api-key": apiKey, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new TtsHttpError(`ElevenLabs ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`, res.status, "elevenlabs");
    return res;
  }
  return {
    id: "elevenlabs",
    defaultModel: "eleven_multilingual_v2",
    languages: ELEVENLABS_LANGUAGES,
    async listVoices(language): Promise<VendorVoice[]> {
      if (!(ELEVENLABS_LANGUAGES as readonly string[]).includes(language)) return [];
      const out: VendorVoice[] = [];
      let token: string | undefined;
      for (let page = 0; page < 10; page++) {
        const q = new URLSearchParams({ page_size: "100", ...(token ? { next_page_token: token } : {}) });
        const body = (await (await call(`/v2/voices?${q}`, { method: "GET" })).json()) as {
          voices: { voice_id: string; name: string; category?: string; labels?: Record<string, string> }[];
          has_more?: boolean;
          next_page_token?: string | null;
        };
        for (const v of body.voices) {
          if (v.category === "cloned") continue; // workspace clones are added through the consent flow
          out.push({ provider: "elevenlabs", provider_voice_id: v.voice_id, display_name: `${v.name} (ElevenLabs)`, language, hints: v.labels ?? {} });
        }
        if (!body.has_more || !body.next_page_token) break;
        token = body.next_page_token;
      }
      return out;
    },
    async synthesize(input: SynthesizeInput): Promise<SynthesizeResult> {
      const model = input.model ?? "eleven_multilingual_v2";
      const res = await call(`/v1/text-to-speech/${encodeURIComponent(input.voiceId)}?output_format=wav_48000`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "audio/wav" },
        body: JSON.stringify({
          text: input.text,
          model_id: model,
          ...(model === "eleven_multilingual_v2" ? {} : { language_code: languageConfig(input.language).bcp47.slice(0, 2) }),
          voice_settings: { speed: Math.min(1.2, Math.max(0.7, input.pace ?? 1)) },
        }),
      });
      const audio = Buffer.from(await res.arrayBuffer());
      return { audio, durationMs: wavInfo(audio).durationMs, chars: [...input.text].length, model };
    },
    async cloneVoice(input: CloneInput) {
      const form = new FormData();
      form.set("name", input.name.slice(0, 100));
      form.append("files", new Blob([new Uint8Array(input.audio)], { type: input.mime }), input.filename);
      const body = (await (await call("/v1/voices/add", { method: "POST", body: form })).json()) as { voice_id?: string };
      if (!body.voice_id) throw new TtsHttpError("ElevenLabs returned no voice id", 502, "elevenlabs");
      return { voiceId: body.voice_id, model: "eleven_multilingual_v2" };
    },
  };
}
