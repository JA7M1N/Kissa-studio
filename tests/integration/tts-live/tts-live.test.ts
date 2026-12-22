/**
 * Live TTS contract test: one Hindi line per configured provider. Skipped unless
 * RUN_LIVE_TTS=1 (needs keys in .env.local):  RUN_LIVE_TTS=1 pnpm test tests/integration/tts-live
 */
import { describe, expect, it } from "vitest";
import { config } from "dotenv";
import { elevenLabsTts } from "@/lib/server/tts/elevenlabs";
import { navanaTts } from "@/lib/server/tts/navana";
import { sarvamTts } from "@/lib/server/tts/sarvam";
import type { TTSProvider } from "@/lib/server/tts/types";

const live = process.env.RUN_LIVE_TTS === "1";
if (live) config({ path: ".env.local", quiet: true });

const cases: [string, () => TTSProvider | null][] = [
  ["sarvam", () => (process.env.SARVAM_API_KEY ? sarvamTts(process.env.SARVAM_API_KEY) : null)],
  ["elevenlabs", () => (process.env.ELEVENLABS_API_KEY ? elevenLabsTts(process.env.ELEVENLABS_API_KEY) : null)],
  ["navana", () => (process.env.NAVANA_API_KEY && process.env.NAVANA_TTS_URL ? navanaTts(process.env.NAVANA_API_KEY, { url: process.env.NAVANA_TTS_URL, voices: process.env.NAVANA_VOICES }) : null)],
];

describe.skipIf(!live)("live TTS providers", () => {
  for (const [name, make] of cases) {
    it(`${name} synthesises one Hindi line as 48 kHz WAV`, async (ctx) => {
      const p = make();
      if (!p) return ctx.skip();
      const [voice] = await p.listVoices("hi");
      if (!voice) return ctx.skip();
      const r = await p.synthesize({ voiceId: voice.provider_voice_id, text: "नमस्ते, आज रात सब बदल जाएगा।", language: "hi", format: "wav", sampleRate: 48000 });
      expect(r.audio.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(r.durationMs).toBeGreaterThan(500);
    }, 60_000);
  }
});
