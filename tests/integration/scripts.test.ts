/** Script generator: full draft pipeline with a mocked model on real Postgres. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { createSeries } from "@/lib/server/series";
import { runBibleChain } from "@/lib/server/bible";
import { runBeatChain } from "@/lib/server/beats";
import { canGenerateFor, draftBatch, draftEpisode, episodesTable } from "@/lib/server/scripts";
import { createGateway } from "@/lib/server/llm/gateway";
import { dbUsageStore } from "@/lib/server/llm/store";
import { parsePricing } from "@/lib/server/llm/pricing";
import { structuredVia } from "@/lib/server/llm/providers/base";
import type { GenerateResult, LLMProvider, ProviderRequest } from "@/lib/server/llm/types";
import type { Beat } from "@/lib/schemas/beats";
import type { DraftBlock, ScriptContent } from "@/lib/schemas/script";
import bible from "../fixtures/bible/hinglish.json";
import batch1 from "../fixtures/beats/batch1.json";
import batch2 from "../fixtures/beats/batch2.json";
import hinglishShort from "../fixtures/scripts/hinglish-latn.json";
import wrongTamil from "../fixtures/scripts/wrong-script.json";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

/** A draft of about `seconds` at 14 graphemes/s: 70-grapheme lines (5 s each) plus two actions. */
function longDraft(line: string, seconds: number, speaker = "Arjun"): { blocks: DraftBlock[] } {
  let l = line;
  while ([...new Intl.Segmenter("und", { granularity: "grapheme" }).segment(l)].length < 70) l += ` ${line}`;
  l = [...new Intl.Segmenter("und", { granularity: "grapheme" }).segment(l)].slice(0, 70).map((x) => x.segment).join("");
  const n = Math.max(1, Math.round((seconds - 4) / 5));
  return {
    blocks: [
      { type: "scene", text: "INT. OFFICE - DAY" },
      { type: "action", text: "Arjun walks in." },
      ...Array.from({ length: n }, (_, i) => ({ type: "dialogue" as const, character: i % 2 ? "Vikram Singh Rathore" : speaker, text: l })),
      { type: "action", text: "Silence." },
    ],
  };
}

describe.skipIf(!hasTestDb)("script generator", () => {
  let ctx: ReturnType<typeof testClient>;
  let owner: string, writer: string;
  let wsId: string, seriesId: string, taSeries: string;
  const calls: ProviderRequest[] = [];
  let draftQueue: unknown[] = [];

  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    calls.push(req);
    let body: unknown;
    if (req.feature.startsWith("bible.")) body = (bible as Record<string, unknown>)[req.feature.slice(6)];
    else if (req.feature === "beats.allocate") body = { episodes: Array.from({ length: 12 }, (_, i) => ({ number: i + 1, act: 1 + Math.floor(i / 3), arc_role: "escalation", focus: "x" })) };
    else if (req.feature === "beats.generate") body = req.messages.at(-1)!.content.includes("episodes 1 to 10") ? batch1 : batch2;
    else if (req.feature === "beats.score") body = { result: [] };
    else if (req.feature === "script.draft") body = draftQueue.shift() ?? longDraft("Aukaat toh kal board meeting mein pata chalegi, sir. Dekhte hain.", 80);
    else if (req.feature === "script.rewrite_selection") body = longDraft("Aukaat toh kal board meeting mein pata chalegi, sir. Dekhte hain.", 80);
    else if (req.feature === "script.register_pass") {
      const blocks = JSON.parse(req.messages.at(-1)!.content.split("Script JSON:\n")[1].split("\nReturn")[0]) as DraftBlock[];
      body = { blocks: blocks.map((b) => (b.type === "dialogue" ? { ...b, text: b.text.replace("சொல்லு", "சொல்லுடா") } : b)) };
    } else if (req.feature === "script.continuity") body = { issues: [{ block_id: "b3", issue: "Arjun knew about the shares too early", fix: "Make him guess." }] };
    else if (req.feature === "script.summary") body = { summary: `Summary of episode ${req.messages.at(-1)!.content.match(/Episode (\d+)/)?.[1]}` };
    return { text: JSON.stringify(body), inputTokens: 500, outputTokens: 500, provider: "anthropic", model: req.model, latencyMs: 1 };
  }
  const provider: LLMProvider = { id: "anthropic", generate, generateStructured: (r, sc) => structuredVia(generate, r, sc) };
  const gw = () =>
    createGateway({
      providers: { anthropic: provider, openai: { ...provider, id: "openai" }, google: { ...provider, id: "google" }, sarvam: { ...provider, id: "sarvam" } },
      store: dbUsageStore(ctx.db),
      pricing: () => parsePricing({ models: [] }, 88),
    });
  const eps = (sid: string) => ctx.db.select().from(s.episodes).where(eq(s.episodes.series_id, sid)).orderBy(asc(s.episodes.number));

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    owner = await createAuthUser(ctx.client, "hw@test.local");
    writer = await createAuthUser(ctx.client, "writer@test.local");
    const [ws] = await ctx.db.insert(s.workspaces).values({ name: "W", slug: "scripts-ws", settings: { flags: { regional_v1: true } } }).returning();
    wsId = ws.id;
    await ctx.db.insert(s.members).values([
      { workspace_id: wsId, user_id: owner, role: "head_writer" },
      { workspace_id: wsId, user_id: writer, role: "writer" },
    ]);
    seriesId = (await createSeries({ userId: owner }, ws, { concept: "Delivery boy CEO", genre: "underdog_rise", language: "hinglish" }, ctx.db)).id;
    await runBibleChain({ workspaceId: wsId, seriesId, userId: owner }, { gateway: gw(), database: ctx.db });
    await runBeatChain({ workspaceId: wsId, seriesId, userId: owner, episodeCount: 12 }, { gateway: gw(), database: ctx.db });

    taSeries = (await createSeries({ userId: owner }, ws, { concept: "Appa's letter", genre: "family_bonds", language: "ta" }, ctx.db)).id;
    await runBibleChain({ workspaceId: wsId, seriesId: taSeries, userId: owner }, { gateway: gw(), database: ctx.db });
    const beat: Omit<Beat, "number"> = { ...(batch1.beats[0] as Beat), characters: [] };
    await ctx.db.insert(s.episodes).values([
      { series_id: taSeries, number: 1, beat },
      { series_id: taSeries, number: 2 },
    ]);
  });
  afterAll(async () => ctx?.client.end());

  it("drafts episode 1: length guard rewrites a short draft, saves v1 with markers and summary", async () => {
    const [ep1] = await eps(seriesId);
    calls.length = 0;
    draftQueue = [hinglishShort];
    const progress: number[] = [];
    const r = await draftEpisode({ workspaceId: wsId, seriesId, userId: owner, episodeId: ep1.id }, { gateway: gw(), database: ctx.db, onProgress: (p) => void progress.push(p) });
    expect(calls.map((c) => c.feature)).toEqual(["script.draft", "script.rewrite_selection", "script.continuity", "script.summary"]);
    // the draft prompt carries the beat, the cast and the rolling summary
    const draftMsg = calls[0].messages.at(-1)!.content;
    expect(draftMsg).toContain("This is the first episode.");
    expect(calls[0].system).toContain("Arjun Yadav");
    expect(r.version_no).toBe(1);
    expect(r.length).toBe("ok");
    expect(r.est_total_ms).toBeGreaterThan(51_000);
    expect(r.continuity_issues).toBe(1);
    expect(progress.at(-1)).toBe(100);

    const [row] = await ctx.db.select().from(s.episodes).where(eq(s.episodes.id, ep1.id));
    expect(row.status).toBe("draft");
    expect(row.summary).toBe("Summary of episode 1");
    const [v] = await ctx.db.select().from(s.scriptVersions).where(eq(s.scriptVersions.id, row.current_version_id!));
    const content = v.content as ScriptContent;
    expect(content.language).toBe("hinglish");
    expect(content.script).toBe("Latn");
    expect(content.blocks.filter((b) => b.type === "hook_marker")).toHaveLength(1);
    expect(content.blocks.filter((b) => b.type === "cliffhanger_marker")).toHaveLength(1);
    const arjun = (await ctx.db.select().from(s.characters).where(eq(s.characters.series_id, seriesId))).find((c) => c.name_roman === "Arjun Yadav")!;
    expect(content.blocks.find((b) => b.type === "dialogue" && b.character === "Arjun")).toMatchObject({ character_id: arjun.id });
    expect(v.source).toBe("ai");
    expect(v.plain_text).toContain("Arjun: Aukaat");
    expect((v.metadata as { continuity: unknown[] }).continuity).toHaveLength(1);
  });

  it("regenerating makes v2 and episode 2 sees episode 1's summary", async () => {
    const [ep1, ep2] = await eps(seriesId);
    const again = await draftEpisode({ workspaceId: wsId, seriesId, userId: owner, episodeId: ep1.id }, { gateway: gw(), database: ctx.db });
    expect(again.version_no).toBe(2);
    calls.length = 0;
    await draftEpisode({ workspaceId: wsId, seriesId, userId: owner, episodeId: ep2.id }, { gateway: gw(), database: ctx.db });
    expect(calls[0].messages.at(-1)!.content).toContain("Ep 1: Summary of episode 1");
  });

  it("batch drafts in episode order regardless of the order asked", async () => {
    const all = await eps(seriesId);
    calls.length = 0;
    const progress: number[] = [];
    const r = await draftBatch(
      { workspaceId: wsId, seriesId, userId: owner, episodeIds: [all[4].id, all[2].id, all[3].id] },
      { gateway: gw(), database: ctx.db, onProgress: (p) => void progress.push(p) },
    );
    expect(r.results.map((x) => ("version_no" in x ? x.episode_id : "err"))).toEqual([all[2].id, all[3].id, all[4].id]);
    const summaries = calls.filter((c) => c.feature === "script.summary").map((c) => c.messages.at(-1)!.content.match(/Episode (\d+)/)?.[1]);
    expect(summaries).toEqual(["3", "4", "5"]);
    expect(Math.round(progress.at(-1)!)).toBe(100);
    // episode 5's draft prompt saw the summaries written earlier in the same batch
    const ep5Draft = calls.filter((c) => c.feature === "script.draft").at(-1)!;
    expect(ep5Draft.messages.at(-1)!.content).toContain("Ep 4: Summary of episode 4");
    const table = await episodesTable(wsId, seriesId, ctx.db);
    expect(table.rows.slice(0, 5).map((x) => x.version_no)).toEqual([2, 1, 1, 1, 1]);
    expect(table.rows[0].continuity).toBe(1);
  });

  it("retries a Romanised Tamil draft once and runs the colloquial register pass", async () => {
    const [ep] = await eps(taSeries);
    calls.length = 0;
    draftQueue = [wrongTamil, longDraft("இது அப்பாவோட கையெழுத்து தானே, சொல்லு எனக்கு உண்மையை", 80, "Kavya")];
    const r = await draftEpisode({ workspaceId: wsId, seriesId: taSeries, userId: owner, episodeId: ep.id }, { gateway: gw(), database: ctx.db });
    const features = calls.map((c) => c.feature);
    expect(features.filter((f) => f === "script.draft")).toHaveLength(2);
    expect(calls[1].messages.at(-1)!.content).toMatch(/wrong script/);
    expect(features).toContain("script.register_pass");
    expect(calls.find((c) => c.feature === "script.register_pass")!.model).toMatch(/sarvam/);
    expect(r.warnings.filter((w) => w.includes("script"))).toEqual([]);
    const [row] = await ctx.db.select().from(s.episodes).where(eq(s.episodes.id, ep.id));
    const [v] = await ctx.db.select().from(s.scriptVersions).where(eq(s.scriptVersions.id, row.current_version_id!));
    expect((v.content as ScriptContent).script).toBe("Taml");
    expect(v.plain_text).toContain("சொல்லுடா");
    expect((v.metadata as { generator: { register_pass: string } }).generator.register_pass).toBe("applied");
  });

  it("refuses an episode without a beat", async () => {
    const [, ep2] = await eps(taSeries);
    const err = await draftEpisode({ workspaceId: wsId, seriesId: taSeries, userId: owner, episodeId: ep2.id }, { gateway: gw(), database: ctx.db }).catch((e) => e);
    expect(err.code).toBe("CONFLICT");
  });

  it("writers may generate only their assigned episodes", () => {
    const w = { role: "writer" as const, user_id: writer };
    expect(canGenerateFor(w, { assignee_id: null })).toBe(false);
    expect(canGenerateFor(w, { assignee_id: writer })).toBe(true);
    expect(canGenerateFor({ role: "head_writer", user_id: owner }, { assignee_id: writer })).toBe(true);
    expect(canGenerateFor({ role: "localization", user_id: owner }, { assignee_id: owner })).toBe(false);
  });
});
