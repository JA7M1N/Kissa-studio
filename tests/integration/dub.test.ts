/** Dubbing end to end with real ffmpeg, a fake TTS vendor and a mocked rephrase model. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { createSeries } from "@/lib/server/series";
import { grant } from "@/lib/server/credits";
import { saveVersion } from "@/lib/server/scripts";
import { createGateway } from "@/lib/server/llm/gateway";
import { dbUsageStore } from "@/lib/server/llm/store";
import { parsePricing } from "@/lib/server/llm/pricing";
import { structuredVia } from "@/lib/server/llm/providers/base";
import { memoryStorage } from "@/lib/server/storage";
import { parseTtsPricing } from "@/lib/server/tts/pricing";
import { pcmToWav } from "@/lib/server/tts/wav";
import { completeUpload, createUpload, qaData, startDubbing, approveDub } from "@/lib/server/dub";
import type { TTSProvider } from "@/lib/server/tts/types";
import type { GenerateResult, LLMProvider, ProviderRequest } from "@/lib/server/llm/types";
import type { Actor } from "@/lib/server/editor";
import type { Block } from "@/lib/schemas/script";
import { graphemeCount } from "@/lib/text";
import { measureLufs, probe } from "@/worker/lib/ffmpeg";
import { runDub } from "@/worker/dub/run";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** Sine tone, 80 ms per grapheme: longer text -> longer audio. */
function toneWav(ms: number, hz = 220): Buffer {
  const n = Math.round((ms / 1000) * 48000);
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / 48000) * 9000), i * 2);
  return pcmToWav(pcm, 48000);
}

const LINES = { d1: "నువ్వు ఇక్కడికి ఎందుకు వచ్చావు", d2: "ఈ ఇల్లు నాది, ఈ పేరు నాది, ఈ కోపం కూడా ఇప్పుడు నాదే అవుతుంది" };

describe.skipIf(!hasTestDb || !hasFfmpeg)("dubbing pipeline", () => {
  let ctx: ReturnType<typeof testClient>;
  let wsId: string, userId: string, seriesId: string, epId: string, locId: string;
  let actor: Actor;
  const store = memoryStorage();
  const tmp = mkdtempSync(path.join(tmpdir(), "dubtest-"));
  let ttsCalls = 0;
  const fakeTts: TTSProvider = {
    id: "sarvam",
    defaultModel: "bulbul:v3",
    languages: ["te"],
    async listVoices() {
      return [];
    },
    async synthesize(i) {
      ttsCalls++;
      const ms = graphemeCount(i.text) * 80;
      return { audio: toneWav(ms, i.voiceId === "priya" ? 330 : 220), durationMs: ms, chars: [...i.text].length, model: "bulbul:v3" };
    },
  };
  const rephrases: string[] = [];
  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    rephrases.push(req.messages.at(-1)!.content);
    return { text: JSON.stringify({ line: "ఈ ఇల్లు నాది" }), inputTokens: 5, outputTokens: 5, provider: "anthropic", model: req.model, latencyMs: 1 };
  }
  const llm: LLMProvider = { id: "anthropic", generate, generateStructured: (r, sc) => structuredVia(generate, r, sc) };
  const deps = () => ({
    gateway: createGateway({ providers: { anthropic: llm }, store: dbUsageStore(ctx.db), pricing: () => parsePricing({ models: [] }, 88) }),
    providers: { sarvam: fakeTts },
    database: ctx.db,
    storage: store,
    pricing: parseTtsPricing({ models: [{ provider: "sarvam", model: "bulbul:v3", per_1k_inr: 3 }] }, 88),
  });

  async function upload(role: string, file: string, mime: string) {
    const body = readFileSync(file);
    const up = await createUpload(actor, epId, { role, mime, bytes: body.length, filename: path.basename(file) }, { database: ctx.db, storage: store });
    const key = [...(await ctx.db.select().from(s.mediaAssets).where(eq(s.mediaAssets.id, up.asset_id)))][0].storage_key;
    await store.put(key, body, mime);
    await completeUpload(actor, up.asset_id, { database: ctx.db, storage: store, enqueueFn: async () => "job" });
  }

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    userId = await createAuthUser(ctx.client, "dub@test.local");
    const [ws] = await ctx.db.insert(s.workspaces).values({ name: "Kissa Films", slug: "dub-ws", settings: { flags: { regional_v1: true } } }).returning();
    wsId = ws.id;
    await ctx.db.insert(s.members).values({ workspace_id: wsId, user_id: userId, role: "owner" });
    actor = { workspaceId: wsId, userId, role: "owner" };
    await grant({ workspaceId: wsId, ms: 60 * 60_000, reason: "purchase", ref: "test-pack" }, ctx.db);
    seriesId = (await createSeries({ userId }, ws, { concept: "Haveli secrets and revenge", genre: "revenge", language: "hi" }, ctx.db)).id;
    const [meera, arjun] = await ctx.db
      .insert(s.characters)
      .values([
        { series_id: seriesId, name_native: "मीरा", name_roman: "Meera", sort: 0 },
        { series_id: seriesId, name_native: "अर्जुन", name_roman: "Arjun", sort: 1 },
      ])
      .returning();
    const blocks: Block[] = [
      { id: "s1", type: "scene", text: "INT. HAVELI - NIGHT" },
      { id: "d1", type: "dialogue", character: "Meera", character_id: meera.id, text: "तुम यहाँ क्यों आए हो?", est_ms: 1800 },
      { id: "d2", type: "dialogue", character: "Arjun", character_id: arjun.id, parenthetical: "[angry]", text: "यह घर मेरा है।", est_ms: 1500 },
    ];
    const [ep] = await ctx.db.insert(s.episodes).values({ series_id: seriesId, number: 1, status: "approved" }).returning();
    epId = ep.id;
    await saveVersion(ctx.db, { episodeId: ep.id, content: { blocks, language: "hi", script: "Deva", est_total_ms: 60000 }, authorId: null, source: "ai", aiSharePct: 100, metadata: {} });
    const [loc] = await ctx.db.insert(s.localizations).values({ series_id: seriesId, target_language: "te", status: "reviewing" }).returning();
    locId = loc.id;
    await ctx.db.insert(s.translatedLines).values([
      { localization_id: loc.id, episode_id: ep.id, block_id: "d1", source_text: "तुम यहाँ क्यों आए हो?", target_text: LINES.d1, status: "approved" },
      { localization_id: loc.id, episode_id: ep.id, block_id: "d2", source_text: "यह घर मेरा है।", target_text: `[angry] ${LINES.d2}`, status: "draft" },
    ]);
    const [v1, v2] = await ctx.db
      .insert(s.voices)
      .values([
        { provider: "sarvam", provider_voice_id: "priya", display_name: "Priya", language: "te" },
        { provider: "sarvam", provider_voice_id: "rahul", display_name: "Rahul", language: "te" },
      ])
      .returning();
    await ctx.db.insert(s.voiceCastings).values([
      { series_id: seriesId, character_id: meera.id, language: "te", voice_id: v1.id, locked: true },
      { series_id: seriesId, character_id: arjun.id, language: "te", voice_id: v2.id, locked: true },
    ]);
    // 6 s sine M&E, 6 s 9:16 test video, original-dialogue SRT
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=110:duration=6:sample_rate=48000", "-af", "volume=-12dB", path.join(tmp, "mne.wav")]);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=navy:s=180x320:d=6:r=15", "-c:v", "libx264", "-pix_fmt", "yuv420p", path.join(tmp, "ep.mp4")]);
    writeFileSync(path.join(tmp, "orig.srt"), "1\n00:00:00,500 --> 00:00:03,000\nतुम यहाँ क्यों आए हो?\n\n2\n00:00:03,200 --> 00:00:04,500\nयह घर मेरा है।\n");
  });
  afterAll(async () => ctx?.client.end());

  it("refuses until every line is approved and cast", async () => {
    await expect(startDubbing(actor, locId, { declaration: true }, { database: ctx.db, enqueueFn: async () => "j" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(runDub({ workspaceId: wsId, userId, localizationId: locId, episodeId: epId }, deps())).rejects.toMatchObject({ code: "CONFLICT" });
    await ctx.db.update(s.translatedLines).set({ status: "approved" }).where(eq(s.translatedLines.block_id, "d2"));
    const sent: unknown[] = [];
    const out = await startDubbing(actor, locId, { declaration: true }, { database: ctx.db, enqueueFn: async (_n, _d, o) => (sent.push(o), "j1") });
    expect(out.episode_ids).toEqual([epId]);
    expect(sent[0]).toMatchObject({ group: { id: wsId } });
  });

  it("script-first: lays lines out, mixes over M&E at about -16 LUFS", async () => {
    await upload("mne", path.join(tmp, "mne.wav"), "audio/wav");
    const r = await runDub({ workspaceId: wsId, userId, localizationId: locId, episodeId: epId }, deps());
    expect(r.mode).toBe("script");
    expect(ttsCalls).toBe(2);
    const [job] = await ctx.db.select().from(s.dubJobs).where(eq(s.dubJobs.id, r.dub_job_id));
    const logs = job.logs as { lines: { start_ms: number; end_ms: number; text: string; flags: string[] }[] };
    expect(logs.lines[0].start_ms).toBe(300);
    expect(logs.lines[1].start_ms).toBe(logs.lines[0].end_ms + 250);
    expect(logs.lines[1].text).toBe(LINES.d2); // [angry] stripped
    // cost = vendor price x characters
    const chars = [...LINES.d1].length + [...LINES.d2].length;
    expect(job.cost_paise).toBeGreaterThanOrEqual(Math.floor((chars * 300) / 1000));
    expect(job.cost_paise).toBeLessThanOrEqual(Math.ceil((chars * 300) / 1000) + 1);
    const assets = await ctx.db.select().from(s.mediaAssets).where(eq(s.mediaAssets.episode_id, epId));
    const mix = assets.find((a) => (a.metadata as { role?: string; dub_job_id?: string }).role === "mix" && (a.metadata as { dub_job_id?: string }).dub_job_id === r.dub_job_id)!;
    expect(mix.metadata).toMatchObject({ ai_generated: true });
    expect(mix.language).toBe("te");
    expect(mix.duration_ms).toBeGreaterThanOrEqual(5950);
    expect(mix.duration_ms).toBeLessThanOrEqual(6050);
    const file = path.join(tmp, "mix-out.wav");
    writeFileSync(file, store.objects.get(mix.storage_key)!);
    expect(Math.abs((await measureLufs(file)) + 16)).toBeLessThan(1.5);
    const [ws] = await ctx.db.select().from(s.workspaces).where(eq(s.workspaces.id, wsId));
    expect(ws.settings.speech_rates?.te).toBeCloseTo(12.5, 0);
    const [loc] = await ctx.db.select().from(s.localizations).where(eq(s.localizations.id, locId));
    expect(loc.status).toBe("qa");
  });

  it("re-running uses the TTS cache: no new vendor calls, no cost", async () => {
    const before = await ctx.db.select().from(s.ttsCalls);
    const r = await runDub({ workspaceId: wsId, userId, localizationId: locId, episodeId: epId }, deps());
    expect(ttsCalls).toBe(2);
    expect(r.cost_paise).toBe(0);
    expect(await ctx.db.select().from(s.ttsCalls)).toHaveLength(before.length);
    // a new take for one line calls the vendor once
    await runDub({ workspaceId: wsId, userId, localizationId: locId, episodeId: epId, takes: { d1: 1 } }, deps());
    expect(ttsCalls).toBe(3);
  });

  it("video mode: fits lines to slots (rephrase, never above 1.15x) and muxes the MP4", async () => {
    await upload("source_video", path.join(tmp, "ep.mp4"), "video/mp4");
    await upload("source_timing", path.join(tmp, "orig.srt"), "application/x-subrip");
    const r = await runDub({ workspaceId: wsId, userId, localizationId: locId, episodeId: epId }, deps());
    expect(r.mode).toBe("video");
    const [job] = await ctx.db.select().from(s.dubJobs).where(eq(s.dubJobs.id, r.dub_job_id));
    const lines = (job.logs as { lines: { block_id: string; tempo: number; flags: string[]; rephrases: number; start_ms: number; text: string }[] }).lines;
    expect(lines.every((l) => l.tempo <= 1.15)).toBe(true);
    const d2 = lines.find((l) => l.block_id === "d2")!;
    expect(d2.start_ms).toBe(3200);
    expect(d2.rephrases).toBeGreaterThan(0);
    expect(d2.flags).toContain("rephrased");
    expect(d2.text).toBe("ఈ ఇల్లు నాది");
    expect(rephrases[0]).toContain("Telugu");
    const [tl] = await ctx.db.select().from(s.translatedLines).where(and(eq(s.translatedLines.localization_id, locId), eq(s.translatedLines.block_id, "d2")));
    expect(tl.target_text).toBe("ఈ ఇల్లు నాది");
    const [video] = await ctx.db.select().from(s.mediaAssets).where(eq(s.mediaAssets.id, r.output_asset_id));
    expect(video.kind).toBe("video");
    const out = path.join(tmp, "out.mp4");
    writeFileSync(out, store.objects.get(video.storage_key)!);
    const p = await probe(out);
    expect(p.streams.map((x) => x.type).sort()).toEqual(["audio", "video"]);
    expect(p.streams.find((x) => x.type === "audio")!.codec).toBe("aac");
    expect(Math.abs(p.duration_ms - 6000)).toBeLessThan(100);
    // Prompt 16: labelled, tagged and backed by a manifest
    expect(p.tags).toMatchObject({ kissa_ai_generated: "true", kissa_ai_components: "dub", kissa_models: "tts:sarvam" });
    const [m] = await ctx.db.select().from(s.complianceManifests).where(eq(s.complianceManifests.asset_id, video.id));
    expect(m).toMatchObject({ id: p.tags!.kissa_manifest_id, label_applied: true, metadata_embedded: true });
    const srtAsset = (await ctx.db.select().from(s.mediaAssets).where(eq(s.mediaAssets.workspace_id, wsId))).find((a) => (a.metadata as { role?: string }).role === "srt" && (a.metadata as { dub_job_id?: string }).dub_job_id === r.dub_job_id)!;
    expect(JSON.parse(store.objects.get(`${srtAsset.storage_key}.provenance.json`)!.toString()).kissa_ai_generated).toBe(true);
    const qa = await qaData(wsId, locId, epId, { database: ctx.db, storage: store });
    expect(Object.keys(qa.urls).sort()).toEqual(["dialogue_stem", "mix", "srt", "video"]);
    expect(await approveDub(actor, locId, epId, ctx.db)).toMatchObject({ status: "approved" });
  }, 60_000);
});
