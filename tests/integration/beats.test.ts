/** Beat planner: 12-episode map with a mocked model on real Postgres. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { createSeries } from "@/lib/server/series";
import { runBibleChain } from "@/lib/server/bible";
import {
  addEpisode,
  assignEpisodes,
  beatPlanner,
  patchBeat,
  proposeBeatFix,
  removeEpisode,
  reorderEpisodes,
  runBeatChain,
  runBeatScore,
  setPaywall,
} from "@/lib/server/beats";
import { createGateway } from "@/lib/server/llm/gateway";
import { dbUsageStore } from "@/lib/server/llm/store";
import { parsePricing } from "@/lib/server/llm/pricing";
import { structuredVia } from "@/lib/server/llm/providers/base";
import type { GenerateResult, LLMProvider, ProviderRequest } from "@/lib/server/llm/types";
import type { Beat, StoredScore } from "@/lib/schemas/beats";
import bible from "../fixtures/bible/hinglish.json";
import batch1 from "../fixtures/beats/batch1.json";
import batch2 from "../fixtures/beats/batch2.json";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

function scoresFor(content: string, cliff: (n: number) => number) {
  const beats = JSON.parse(content.split("Beats: ")[1].split("\nReturn")[0]) as Beat[];
  return beats.map((b) => ({
    number: b.number,
    hook_score: 8,
    cliffhanger_score: cliff(b.number),
    novelty_score: 8,
    issues: cliff(b.number) < 7 ? ["Weak ending"] : [],
    fix_suggestion: cliff(b.number) < 7 ? "End on the slap." : "",
  }));
}

describe.skipIf(!hasTestDb)("beat planner", () => {
  let ctx: ReturnType<typeof testClient>;
  let owner: string, writer: string;
  let wsId: string, seriesId: string;
  let cliff = (n: number): number => (n === 10 ? 9.5 : 8);
  const calls: ProviderRequest[] = [];

  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    calls.push(req);
    const content = req.messages.at(-1)!.content;
    let body: unknown;
    if (req.feature.startsWith("bible.")) body = (bible as Record<string, unknown>)[req.feature.slice(6)];
    else if (req.feature === "beats.allocate") body = { episodes: Array.from({ length: 12 }, (_, i) => ({ number: i + 1, act: 1 + Math.floor(i / 3), arc_role: "escalation", focus: "x" })) };
    else if (req.feature === "beats.generate") body = content.includes("episodes 1 to 10") ? batch1 : batch2;
    else if (req.feature === "beats.score") body = { result: scoresFor(content, cliff) };
    else if (req.feature === "beats.fix") {
      const b = JSON.parse(content.split("Beat to fix: ")[1].split("\n")[0]) as Beat;
      body = { ...b, cliffhanger: { ...b.cliffhanger, text: "Vikram ki gun Arjun ke maathe par." } };
    }
    return { text: JSON.stringify(body), inputTokens: 500, outputTokens: 500, provider: "anthropic", model: req.model, latencyMs: 1 };
  }
  const provider: LLMProvider = { id: "anthropic", generate, generateStructured: (r, sc) => structuredVia(generate, r, sc) };
  // beats.score routes to openai first by default; route everything to the mock.
  const gw = () =>
    createGateway({
      providers: { anthropic: provider, openai: { ...provider, id: "openai" } },
      store: dbUsageStore(ctx.db),
      pricing: () => parsePricing({ models: [] }, 88),
    });

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    owner = await createAuthUser(ctx.client, "hw@test.local");
    writer = await createAuthUser(ctx.client, "writer@test.local");
    const [ws] = await ctx.db.insert(s.workspaces).values({ name: "W", slug: "beats-ws" }).returning();
    wsId = ws.id;
    await ctx.db.insert(s.members).values([
      { workspace_id: wsId, user_id: owner, role: "head_writer" },
      { workspace_id: wsId, user_id: writer, role: "writer" },
    ]);
    const row = await createSeries({ userId: owner }, ws, { concept: "Ek gareeb delivery boy ko pata chalta hai", genre: "underdog_rise", language: "hinglish" }, ctx.db);
    seriesId = row.id;
  });
  afterAll(async () => ctx?.client.end());

  it("refuses to plan beats before the bible exists", async () => {
    const err = await runBeatChain({ workspaceId: wsId, seriesId, userId: owner, episodeCount: 12 }, { gateway: gw(), database: ctx.db }).catch((e) => e);
    expect(err.code).toBe("CONFLICT");
  });

  it("generates and scores a 12-episode map", async () => {
    await runBibleChain({ workspaceId: wsId, seriesId, userId: owner }, { gateway: gw(), database: ctx.db });
    calls.length = 0;
    const progress: number[] = [];
    const r = await runBeatChain({ workspaceId: wsId, seriesId, userId: owner, episodeCount: 12 }, { gateway: gw(), database: ctx.db, onProgress: (p) => void progress.push(p) });
    expect(r).toEqual({ episodes: 12, scored: 12 });
    expect(calls.map((c) => c.feature)).toEqual(["beats.allocate", "beats.generate", "beats.generate", "beats.score"]);
    // second batch gets the rolling summary and recent cliffhanger types
    expect(calls[2].messages[0].content).toContain("Story so far");
    expect(calls[2].system).toMatch(/ep 10: \w+/);
    expect(Math.round(progress.at(-1)!)).toBe(100);

    const p = await beatPlanner(wsId, seriesId, ctx.db);
    expect(p.episodes).toHaveLength(12);
    expect(p.episodes[9].beat?.arc_role).toBe("paywall_halfreveal");
    // character names from the model were mapped to character ids
    const arjun = p.characters.find((c) => c.name === "Arjun Yadav")!;
    expect(p.episodes[0].beat?.characters).toContain(arjun.id);
    expect(p.episodes[9].score?.cliffhanger_score).toBe(9.5);
    expect(p.rules.filter((x) => x.rule === "paywall_strongest")).toEqual([]);
    const [srs] = await ctx.db.select().from(s.series).where(eq(s.series.id, seriesId));
    expect(srs.status).toBe("writing");
  });

  it("a weakened ep 5 cliffhanger is flagged with a fix after re-scoring", async () => {
    const p = await beatPlanner(wsId, seriesId, ctx.db);
    const ep5 = p.episodes[4];
    const { number: _n, ...rest } = ep5.beat!;
    void _n;
    await patchBeat({ userId: owner }, wsId, ep5.id, { beat: { ...rest, cliffhanger: { type: "emotional", text: "Woh chala jaata hai.", open_question: "Ab kya?" }, twist_ids: [] } }, ctx.db);
    const stale = await beatPlanner(wsId, seriesId, ctx.db);
    expect(stale.episodes[4].score?.stale).toBe(true);
    cliff = (n) => (n === 5 ? 4 : n === 10 ? 9.5 : 8);
    await runBeatScore({ workspaceId: wsId, seriesId, userId: owner }, { gateway: gw(), database: ctx.db });
    const after = await beatPlanner(wsId, seriesId, ctx.db);
    const s5 = after.episodes[4].score as StoredScore;
    expect(s5.cliffhanger_score).toBe(4);
    expect(s5.fix_suggestion).toBe("End on the slap.");
    expect(after.rules.some((r) => r.rule === "dropoff_zone_novelty" && r.episodes.includes(5))).toBe(true);
  });

  it("Fix proposes a beat without saving it", async () => {
    const p = await beatPlanner(wsId, seriesId, ctx.db);
    const before = p.episodes[4].beat;
    const proposed = await proposeBeatFix({ workspaceId: wsId, userId: owner }, p.episodes[4].id, { instruction: "Make it a threat" }, { gateway: gw(), database: ctx.db });
    expect(proposed.number).toBe(5);
    expect(proposed.cliffhanger.text).toContain("gun");
    expect(calls.at(-1)!.messages[0].content).toContain("Make it a threat");
    const again = await beatPlanner(wsId, seriesId, ctx.db);
    expect(again.episodes[4].beat).toEqual(before);
  });

  it("moving the paywall to 10 re-runs the paywall checks", async () => {
    await setPaywall({ userId: owner }, wsId, seriesId, { paywall_episode: 10 }, ctx.db);
    const p = await beatPlanner(wsId, seriesId, ctx.db);
    expect(p.series.format.paywall_episode).toBe(10);
    expect(p.rules.some((r) => r.rule === "paywall_strongest" && r.episodes.includes(9))).toBe(true);
    await expect(setPaywall({ userId: owner }, wsId, seriesId, { paywall_episode: 14 }, ctx.db)).rejects.toThrow();
    await setPaywall({ userId: owner }, wsId, seriesId, { paywall_episode: 11 }, ctx.db);
  });

  it("reorders, adds and removes episodes, keeping numbers contiguous", async () => {
    const eps = async () => ctx.db.select().from(s.episodes).where(eq(s.episodes.series_id, seriesId)).orderBy(asc(s.episodes.number));
    const start = await eps();
    const order = start.map((e) => e.id);
    [order[0], order[1]] = [order[1], order[0]];
    await reorderEpisodes({ userId: owner }, wsId, seriesId, { order }, ctx.db);
    const re = await eps();
    expect(re[0].id).toBe(start[1].id);
    expect((re[0].beat as Beat).number).toBe(1);
    await expect(reorderEpisodes({ userId: owner }, wsId, seriesId, { order: order.slice(1) }, ctx.db)).rejects.toThrow(/every episode/);

    const added = await addEpisode({ userId: owner }, wsId, seriesId, 3, ctx.db);
    expect(added.number).toBe(4);
    let now = await eps();
    expect(now.map((e) => e.number)).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
    await removeEpisode({ userId: owner }, wsId, added.id, ctx.db);
    now = await eps();
    expect(now).toHaveLength(12);
    expect(now.map((e) => e.number)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  it("assigns episodes only to workspace members", async () => {
    const e = await ctx.db.select().from(s.episodes).where(eq(s.episodes.series_id, seriesId)).limit(3);
    const n = await assignEpisodes({ userId: owner }, wsId, seriesId, { episode_ids: e.map((x) => x.id), assignee_id: writer }, ctx.db);
    expect(n).toBe(3);
    const stranger = await createAuthUser(ctx.client, "nobody@test.local");
    await expect(assignEpisodes({ userId: owner }, wsId, seriesId, { episode_ids: [e[0].id], assignee_id: stranger }, ctx.db)).rejects.toThrow(/not a member/);
  });
});
