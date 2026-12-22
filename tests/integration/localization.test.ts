/** Localization end to end with a mocked Sarvam translator and LLM gateway. */
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { createSeries } from "@/lib/server/series";
import { saveVersion } from "@/lib/server/scripts";
import {
  approveUnflagged,
  episodeSubtitles,
  exportSubtitles,
  listLocalizations,
  reviewData,
  startLocalization,
  translateEpisode,
  updateLine,
  type MachineTranslator,
} from "@/lib/server/localization";
import { createGateway } from "@/lib/server/llm/gateway";
import { dbUsageStore } from "@/lib/server/llm/store";
import { parsePricing } from "@/lib/server/llm/pricing";
import { structuredVia } from "@/lib/server/llm/providers/base";
import { memoryStorage } from "@/lib/server/storage";
import type { GenerateResult, LLMProvider, ProviderRequest } from "@/lib/server/llm/types";
import type { Block } from "@/lib/schemas/script";
import type { Actor } from "@/lib/server/editor";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

const blocks = (n: number): Block[] => [
  { id: "s1", type: "scene", text: "INT. HAVELI - NIGHT" },
  { id: "d1", type: "dialogue", character: "Meera", text: `अर्जुन, राजगढ़ छोड़ दो। एपिसोड ${n}`, est_ms: 2400 },
  { id: "a1", type: "action", text: "Thunder." },
  { id: "d2", type: "dialogue", character: "Arjun", text: "कभी नहीं, मीरा।", est_ms: 1600 },
  { id: "o1", type: "onscreen_text", text: "एक साल बाद" },
];

/** Tamil-ish mock: maps known Hindi to Tamil, keeps ⟦G⟧ placeholders. */
const DICT: [RegExp, string][] = [
  [/छोड़ दो।/, "விட்டுப் போ."],
  [/एपिसोड (\d+)/, "எபிசோட் $1"],
  [/कभी नहीं,/, "ஒருபோதும் இல்லை,"],
  [/एक साल बाद/, "வருடம் பின்"],
];
function tamilish(t: string) {
  let out = t;
  for (const [re, rep] of DICT) out = out.replace(re, rep);
  return out;
}

describe.skipIf(!hasTestDb)("localization", () => {
  let ctx: ReturnType<typeof testClient>;
  let wsId: string, userId: string, seriesId: string;
  let actor: Actor;
  const epIds: string[] = [];
  const llmCalls: ProviderRequest[] = [];
  const mtCalls: string[] = [];
  const translitCalls: string[] = [];
  const store = memoryStorage();
  let failMt = false;

  const translator: MachineTranslator = {
    async translate({ text, target }) {
      if (failMt) throw new Error("sarvam 503");
      mtCalls.push(`${target}:${text}`);
      return tamilish(text);
    },
    async transliterate({ text, target }) {
      translitCalls.push(`${target}:${text}`);
      const map: Record<string, string> = { Meera: "மீரா", Arjun: "அர்ஜுன்", Rajgarh: "ராஜ்கர்" };
      if (target === "en-IN") return { "மீரா": "Meera" }[text] ?? "Roman text";
      return map[text] ?? text;
    },
  };

  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    llmCalls.push(req);
    const json = req.messages.at(-1)!.content.split("Scene (context and lines to translate):\n")[1].split("\nReturn JSON")[0];
    const lines = (JSON.parse(json) as { block_id: string; text: string }[]).map((l) => ({ block_id: l.block_id, text: tamilish(l.text) }));
    return { text: JSON.stringify({ lines }), inputTokens: 10, outputTokens: 10, provider: "anthropic", model: req.model, latencyMs: 1 };
  }
  const provider: LLMProvider = { id: "anthropic", generate, generateStructured: (r, sc) => structuredVia(generate, r, sc) };
  const gw = () => createGateway({ providers: { anthropic: provider }, store: dbUsageStore(ctx.db), pricing: () => parsePricing({ models: [] }, 88) });

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    userId = await createAuthUser(ctx.client, "loc@test.local");
    const [ws] = await ctx.db.insert(s.workspaces).values({ name: "Kissa Films", slug: "loc-ws", settings: { flags: { regional_v1: true } } }).returning();
    wsId = ws.id;
    await ctx.db.insert(s.members).values({ workspace_id: wsId, user_id: userId, role: "localization" });
    actor = { workspaceId: wsId, userId, role: "localization" };
    seriesId = (await createSeries({ userId }, ws, { concept: "Haveli secrets and revenge", genre: "revenge", language: "hi" }, ctx.db)).id;
    await ctx.db.insert(s.characters).values([
      { series_id: seriesId, name_native: "मीरा", name_roman: "Meera", gender: "female" },
      { series_id: seriesId, name_native: "अर्जुन", name_roman: "Arjun", gender: "male" },
    ]);
    await ctx.db.insert(s.glossaryTerms).values({ series_id: seriesId, term_native: "राजगढ़", term_roman: "Rajgarh", kind: "place", do_not_translate: true });
    for (let n = 1; n <= 3; n++) {
      const [ep] = await ctx.db.insert(s.episodes).values({ series_id: seriesId, number: n, status: n <= 2 ? "approved" : "draft" }).returning();
      await saveVersion(ctx.db, { episodeId: ep.id, content: { blocks: blocks(n), language: "hi", script: "Deva", est_total_ms: 60000 }, authorId: null, source: "ai", aiSharePct: 100, metadata: {} });
      epIds.push(ep.id);
    }
  });
  afterAll(async () => ctx?.client.end());

  let locId: string;

  it("refuses non-localizers and the source language", async () => {
    await expect(startLocalization({ ...actor, role: "writer" }, seriesId, { target_language: "ta" }, ctx.db)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(startLocalization(actor, seriesId, { target_language: "hi" }, ctx.db)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("creates lines for dialogue and on-screen text of approved episodes only", async () => {
    const r = await startLocalization(actor, seriesId, { target_language: "ta" }, ctx.db);
    locId = r.localization.id;
    expect(r.episode_ids).toEqual([epIds[0], epIds[1]]);
    const lines = await ctx.db.select().from(s.translatedLines).where(eq(s.translatedLines.localization_id, locId));
    expect(lines).toHaveLength(6);
    expect(new Set(lines.map((l) => l.block_id))).toEqual(new Set(["d1", "d2", "o1"]));
    // idempotent
    expect((await startLocalization(actor, seriesId, { target_language: "ta" }, ctx.db)).episode_ids).toEqual([]);
  });

  it("translates with Sarvam, locks names, logs cost to llm_calls", async () => {
    const r = await translateEpisode({ workspaceId: wsId, userId, localizationId: locId, episodeId: epIds[0] }, { gateway: gw(), translator, database: ctx.db });
    expect(r.translated).toBe(3);
    expect(mtCalls.every((c) => c.startsWith("ta-IN:"))).toBe(true);
    expect(mtCalls.join(" ")).not.toMatch(/मीरा|अर्जुन|राजगढ़/);
    const lines = await ctx.db.select().from(s.translatedLines).where(and(eq(s.translatedLines.localization_id, locId), eq(s.translatedLines.episode_id, epIds[0])));
    const d1 = lines.find((l) => l.block_id === "d1")!;
    expect(d1.target_text).toBe("அர்ஜுன், ராஜ்கர் விட்டுப் போ. எபிசோட் 1");
    expect(lines.find((l) => l.block_id === "d2")!.target_text).toBe("ஒருபோதும் இல்லை, மீரா।");
    const [loc] = await ctx.db.select().from(s.localizations).where(eq(s.localizations.id, locId));
    expect(Object.values(loc.name_map)).toEqual(expect.arrayContaining(["மீரா", "அர்ஜுன்", "ராஜ்கர்"]));
    const calls = await ctx.db.select().from(s.llmCalls).where(and(eq(s.llmCalls.workspace_id, wsId), eq(s.llmCalls.provider, "sarvam")));
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.cost_paise > 0 && c.feature === "loc.translate")).toBe(true);
    expect(llmCalls).toHaveLength(0);
  });

  it("reuses the name map instead of transliterating again", async () => {
    const before = translitCalls.length;
    failMt = true; // Sarvam down: falls back to the LLM route for the rest of the episode
    await translateEpisode({ workspaceId: wsId, userId, localizationId: locId, episodeId: epIds[1] }, { gateway: gw(), translator, database: ctx.db });
    failMt = false;
    expect(translitCalls.length).toBe(before);
    expect(llmCalls).toHaveLength(1);
    expect(llmCalls[0].messages.at(-1)!.content).toContain("⟦G");
    const fallback = await ctx.db.select().from(s.llmCalls).where(and(eq(s.llmCalls.workspace_id, wsId), eq(s.llmCalls.status, "fallback")));
    expect(fallback).toHaveLength(1);
    const lines = await ctx.db.select().from(s.translatedLines).where(and(eq(s.translatedLines.localization_id, locId), eq(s.translatedLines.episode_id, epIds[1])));
    expect(lines.find((l) => l.block_id === "d1")!.target_text).toBe("அர்ஜுன், ராஜ்கர் விட்டுப் போ. எபிசோட் 2");
    const [loc] = await ctx.db.select().from(s.localizations).where(eq(s.localizations.id, locId));
    expect(loc.status).toBe("reviewing");
  });

  it("lists flagged first in review data, edits re-flag, approve-unflagged skips flags", async () => {
    const d = await reviewData(wsId, seriesId, "ta", ctx.db);
    expect(d.lines.map((l) => `${l.episode_number}:${l.block_id}`)).toEqual(["1:d1", "1:d2", "1:o1", "2:d1", "2:d2", "2:o1"]);
    const line = d.lines.find((l) => l.episode_number === 1 && l.block_id === "d2")!;
    const edited = await updateLine(actor, locId, line.id, { action: "edit", target_text: "ஒருபோதும் இல்லை மீரா, ஒருபோதும் இல்லை, ஒருபோதும் இல்லை!" }, ctx.db);
    expect(edited.flags).toContain("length_over");
    const r = await approveUnflagged(actor, locId, epIds[0], ctx.db);
    expect(r.approved).toBe(2);
    await updateLine(actor, locId, line.id, { action: "edit", target_text: "ஒருபோதும் இல்லை, மீரா." }, ctx.db);
    await updateLine(actor, locId, line.id, { action: "approve" }, ctx.db);
    await updateLine(actor, locId, line.id, { action: "note", notes: "Check with Chennai reviewer" }, ctx.db);
    await expect(updateLine({ ...actor, role: "viewer" }, locId, line.id, { action: "approve" }, ctx.db)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const [loc] = await listLocalizations(wsId, seriesId, ctx.db);
    expect(loc).toMatchObject({ target_language: "ta", total: 6, approved: 3 });
    const audits = await ctx.db.select().from(s.auditLog).where(eq(s.auditLog.workspace_id, wsId));
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["localization.started", "translation.edit", "translation.approve_unflagged", "translation.note"]));
  });

  it("builds valid SRT from approved lines with estimated timings", async () => {
    const sub = await episodeSubtitles(wsId, locId, epIds[0], { speaker_prefix: true }, { database: ctx.db });
    expect(sub.missing).toBe(0);
    expect(sub.errors).toEqual([]);
    expect(sub.srt).toContain("00:00:00,000 --> 00:00:02,400");
    // d2 starts after d1 (2.4 s) + action (2 s)
    expect(sub.srt).toContain("00:00:04,400 --> ");
    expect(sub.srt).toContain("மீரா: அர்ஜுன், ராஜ்கர்");
    const roman = await episodeSubtitles(wsId, locId, epIds[0], { roman: true }, { database: ctx.db, translator });
    expect(roman.srt).toContain("Roman text");
    await expect(episodeSubtitles(wsId, locId, epIds[0], { roman: true }, { database: ctx.db })).rejects.toMatchObject({ code: "CONFLICT" });
    const ep2 = await episodeSubtitles(wsId, locId, epIds[1], {}, { database: ctx.db });
    expect(ep2.missing).toBe(2);
  });

  it("exports a ZIP of SRT + ASS per episode as a media asset", async () => {
    const r = await exportSubtitles({ workspaceId: wsId, userId, localizationId: locId, options: { bom: true } }, { gateway: gw(), database: ctx.db, storage: store });
    const [asset] = await ctx.db.select().from(s.mediaAssets).where(eq(s.mediaAssets.id, r.asset_id));
    expect(asset.metadata).toMatchObject({ export_kind: "srt", ai_assisted: true, episodes: [1, 2] });
    const zip = await JSZip.loadAsync(store.objects.get(asset.storage_key)!);
    expect(Object.keys(zip.files).sort()).toEqual(["ep001_ta.ass", "ep001_ta.srt", "ep002_ta.ass", "ep002_ta.srt", "report.json"]);
    const srt = await zip.file("ep001_ta.srt")!.async("string");
    expect(srt.charCodeAt(0)).toBe(0xfeff);
  });

  it("keeps other workspaces out", async () => {
    await expect(updateLine({ ...actor, workspaceId: "00000000-0000-7000-8000-000000000000" }, locId, epIds[0], { action: "approve" }, ctx.db)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
