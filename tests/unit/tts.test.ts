/** TTS adapters with mocked HTTP, WAV helpers, pricing. */
import { describe, expect, it } from "vitest";
import { elevenLabsTts } from "@/lib/server/tts/elevenlabs";
import { navanaTts } from "@/lib/server/tts/navana";
import { parseTtsPricing, ttsCostPaise } from "@/lib/server/tts/pricing";
import { BULBUL_V3_SPEAKERS, sarvamTts } from "@/lib/server/tts/sarvam";
import { pcmToWav, silenceWav, wavInfo } from "@/lib/server/tts/wav";

type Call = { url: string; init: RequestInit };
function fakeFetch(respond: (c: Call) => Response) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    const c = { url: String(url), init: init ?? {} };
    calls.push(c);
    return respond(c);
  }) as typeof fetch;
  return { fn, calls };
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

describe("wav", () => {
  it("reads duration and wraps PCM", () => {
    const w = silenceWav(1500);
    expect(wavInfo(w)).toMatchObject({ sampleRate: 48000, channels: 1, bitsPerSample: 16, durationMs: 1500 });
    expect(wavInfo(pcmToWav(Buffer.alloc(24000 * 2), 24000)).durationMs).toBe(1000);
    expect(() => wavInfo(Buffer.from("nope"))).toThrow();
  });
});

describe("pricing", () => {
  const table = parseTtsPricing(
    { models: [{ provider: "sarvam", model: "bulbul:v3", per_1k_inr: 3 }, { provider: "elevenlabs", model: "eleven_multilingual_v2", per_1k_usd: 0.08 }] },
    88,
  );
  it("converts to paise and rounds up", () => {
    expect(ttsCostPaise(table, "sarvam", "bulbul:v3", 1000)).toBe(300);
    expect(ttsCostPaise(table, "sarvam", "bulbul:v3", 1)).toBe(1);
    expect(ttsCostPaise(table, "elevenlabs", "eleven_multilingual_v2", 1000)).toBe(704);
    expect(ttsCostPaise(table, "x", "y", 1000)).toBe(0);
  });
});

describe("sarvam TTS", () => {
  it("lists the Bulbul v3 speakers for supported languages only", async () => {
    const p = sarvamTts("k", fakeFetch(() => json({})).fn);
    expect(await p.listVoices("ta")).toHaveLength(BULBUL_V3_SPEAKERS.length);
    expect(await p.listVoices("xx")).toEqual([]);
  });
  it("posts /text-to-speech with 48 kHz WAV and decodes base64 audio", async () => {
    const f = fakeFetch(() => json({ request_id: "r", audios: [silenceWav(2000).toString("base64")] }));
    const r = await sarvamTts("key", f.fn).synthesize({ voiceId: "priya", text: "क्षमा कीजिए", language: "hinglish", pace: 3, pitch: 1, format: "wav", sampleRate: 48000 });
    expect(f.calls[0].url).toBe("https://api.sarvam.ai/text-to-speech");
    expect((f.calls[0].init.headers as Record<string, string>)["api-subscription-key"]).toBe("key");
    const body = JSON.parse(String(f.calls[0].init.body));
    expect(body).toMatchObject({ language_code: "hi-IN", model: "bulbul:v3", speaker: "priya", pace: 2, pitch: 0.5, speech_sample_rate: 48000, output_audio_codec: "wav" });
    expect(r).toMatchObject({ durationMs: 2000, chars: 11, model: "bulbul:v3" });
  });
  it("uses /voices/clone for cloned voices and maps errors", async () => {
    const f = fakeFetch((c) => (c.url.endsWith("/voices/clone") ? json({ audio_b64: silenceWav(500).toString("base64") }) : json({ error: "bad" }, 400)));
    const p = sarvamTts("key", f.fn);
    const r = await p.synthesize({ voiceId: "svc-123", text: "hello", language: "en-IN", format: "wav", sampleRate: 48000 });
    expect(r.model).toBe("voice-clone");
    expect((f.calls[0].init.body as FormData).get("voice_id")).toBe("svc-123");
    await expect(p.synthesize({ voiceId: "priya", text: "x", language: "hi", format: "wav", sampleRate: 48000 })).rejects.toMatchObject({ status: 400, provider: "sarvam" });
  });
  it("creates instant clones", async () => {
    const f = fakeFetch(() => json({ status: "success", data: { voice_id: "svc-9", status: "saved" } }, 201));
    const out = await sarvamTts("k", f.fn).cloneVoice!({ name: "Asha", language: "hi", audio: silenceWav(100), filename: "ref.wav", mime: "audio/wav" });
    expect(out.voiceId).toBe("svc-9");
    expect(f.calls[0].url).toBe("https://api.sarvam.ai/voices/create");
    expect((f.calls[0].init.body as FormData).get("language")).toBe("hi-IN");
  });
});

describe("elevenlabs TTS", () => {
  it("pages through voices and skips clones", async () => {
    const f = fakeFetch((c) =>
      c.url.includes("next_page_token")
        ? json({ voices: [{ voice_id: "b", name: "B", labels: { gender: "male" } }], has_more: false })
        : json({ voices: [{ voice_id: "a", name: "A" }, { voice_id: "c", name: "C", category: "cloned" }], has_more: true, next_page_token: "t" }),
    );
    const list = await elevenLabsTts("k", f.fn).listVoices("hi");
    expect(list.map((v) => v.provider_voice_id)).toEqual(["a", "b"]);
    expect(list[1].hints).toEqual({ gender: "male" });
  });
  it("requests wav_48000", async () => {
    const f = fakeFetch(() => new Response(new Uint8Array(silenceWav(1000)), { status: 200 }));
    const r = await elevenLabsTts("k", f.fn).synthesize({ voiceId: "a b", text: "Hi", language: "hi", format: "wav", sampleRate: 48000 });
    expect(f.calls[0].url).toBe("https://api.elevenlabs.io/v1/text-to-speech/a%20b?output_format=wav_48000");
    expect((f.calls[0].init.headers as Record<string, string>)["xi-api-key"]).toBe("k");
    expect(r.durationMs).toBe(1000);
  });
});

describe("navana TTS", () => {
  it("refuses without a configured URL and lists configured voices", async () => {
    const p = navanaTts("k", { voices: "v1:Asha:hi,v2:Ravi:ta" });
    expect((await p.listVoices("hi")).map((v) => v.provider_voice_id)).toEqual(["v1"]);
    await expect(p.synthesize({ voiceId: "v1", text: "x", language: "hi", format: "wav", sampleRate: 48000 })).rejects.toMatchObject({ status: 501 });
  });
});
