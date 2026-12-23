import "server-only";
import { currentSeriesId } from "../cost-context";
import { ttsCalls } from "@/db/schema";
import { db as defaultDb, type DB } from "../db";
import { env } from "../env";
import { elevenLabsTts } from "./elevenlabs";
import { navanaTts } from "./navana";
import { loadTtsPricing, ttsCostPaise, type TtsPriceRow } from "./pricing";
import { sarvamTts } from "./sarvam";
import type { CloneInput, SynthesizeInput, SynthesizeResult, TTSProvider, TtsProviderId } from "./types";

export type { TTSProvider, TtsProviderId, SynthesizeInput, SynthesizeResult, VendorVoice } from "./types";

export type TtsRegistry = Partial<Record<TtsProviderId, TTSProvider>>;

/** Providers that have keys configured. Sarvam is required; the others are optional. */
export function ttsProviders(): TtsRegistry {
  const e = env();
  const out: TtsRegistry = { sarvam: sarvamTts(e.SARVAM_API_KEY) };
  if (e.ELEVENLABS_API_KEY) out.elevenlabs = elevenLabsTts(e.ELEVENLABS_API_KEY);
  if (e.NAVANA_API_KEY && e.NAVANA_TTS_URL) out.navana = navanaTts(e.NAVANA_API_KEY, { url: e.NAVANA_TTS_URL, voices: e.NAVANA_VOICES });
  return out;
}

export interface TtsDeps {
  providers: TtsRegistry;
  database?: DB;
  pricing?: TtsPriceRow[];
}

function pricing(deps: TtsDeps) {
  return deps.pricing ?? loadTtsPricing(env().USD_INR_RATE);
}

/** Synthesize and log to tts_calls (ok or error). */
export async function synthesizeLogged(
  deps: TtsDeps,
  provider: TtsProviderId,
  input: Omit<SynthesizeInput, "format" | "sampleRate">,
  meta: { workspaceId: string | null; userId?: string | null; purpose?: string },
): Promise<SynthesizeResult> {
  const p = deps.providers[provider];
  const database = deps.database ?? defaultDb();
  if (!p) throw new Error(`TTS provider ${provider} is not configured`);
  const started = Date.now();
  try {
    const r = await p.synthesize({ ...input, format: "wav", sampleRate: 48000 });
    await database.insert(ttsCalls).values({
      workspace_id: meta.workspaceId,
      user_id: meta.userId ?? null,
      provider,
      model: r.model,
      voice_id: input.voiceId,
      purpose: meta.purpose ?? "tts",
      chars: r.chars,
      cost_paise: ttsCostPaise(pricing(deps), provider, r.model, r.chars),
      duration_ms: r.durationMs,
      latency_ms: Date.now() - started,
      status: "ok",
      series_id: currentSeriesId(),
    });
    return r;
  } catch (err) {
    await database.insert(ttsCalls).values({
      workspace_id: meta.workspaceId,
      user_id: meta.userId ?? null,
      provider,
      model: input.model ?? p.defaultModel,
      voice_id: input.voiceId,
      purpose: meta.purpose ?? "tts",
      chars: input.text.length,
      latency_ms: Date.now() - started,
      status: "error",
      error: String(err).slice(0, 300),
      series_id: currentSeriesId(),
    });
    throw err;
  }
}

export async function cloneLogged(deps: TtsDeps, provider: TtsProviderId, input: CloneInput, meta: { workspaceId: string; userId: string }) {
  const p = deps.providers[provider];
  if (!p?.cloneVoice) throw new Error(`${provider} can't clone voices`);
  const started = Date.now();
  const out = await p.cloneVoice(input);
  await (deps.database ?? defaultDb()).insert(ttsCalls).values({
    workspace_id: meta.workspaceId,
    user_id: meta.userId,
    provider,
    model: out.model,
    voice_id: out.voiceId,
    purpose: "clone",
    latency_ms: Date.now() - started,
    status: "ok",
  });
  return out;
}

/** Price of `chars` characters on this provider/model, in paise. */
export function ttsCost(deps: TtsDeps, provider: TtsProviderId, model: string, chars: number): number {
  return ttsCostPaise(pricing(deps), provider, model, chars);
}
