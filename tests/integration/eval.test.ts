/** Script Doctor on real Postgres with mocked providers. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { createSeries } from "@/lib/server/series";
import { saveVersion } from "@/lib/server/scripts";
import type { Actor } from "@/lib/server/editor";
import { actOnLineComment, calibration, evaluateEpisode, evaluateSeries, hookCheckPublic, latestEpisodeEvaluation, latestSeriesEvaluation, saveHumanScores } from "@/lib/server/eval";
import { DIMENSION_KEYS } from "@/lib/eval/rubric";
import { createGateway } from "@/lib/server/llm/gateway";
import { dbUsageStore } from "@/lib/server/llm/store";
import { parsePricing } from "@/lib/server/llm/pricing";
import { structuredVia } from "@/lib/server/llm/providers/base";
import type { GenerateResult, LLMProvider, ProviderId, ProviderRequest } from "@/lib/server/llm/types";
import type { ScriptContent } from "@/lib/schemas/script";
import weakEpisode from "../fixtures/eval/weak-episode.json";
import weakResult from "../fixtures/eval/weak-result.json";
import batch1 from "../fixtures/beats/batch1.json";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

describe.skipIf(!hasTestDb)("script doctor", () => {
  let ctx: ReturnType<typeof testClient>;
  let hw: Actor, writer: Actor;
  let seriesId: string, epId: string;
  const calls: ProviderRequest[] = [];

  function provider(id: ProviderId): LLMProvider {
    async function generate(req: ProviderRequest): Promise<GenerateResult> {
      calls.push(req);
      let body: unknown;
      if (req.feature === "eval.episode") body = weakResult;
      else if (req.feature === "eval.series")
        body = { retention_risks: [{ episode_range: "4-6", reason: "No new twist" }], pacing_notes: "Slow middle", paywall_assessment: "Ep 10 half-reveal works", character_arc_notes: "Meera static", genre_fit_notes: "Fits revenge", overall: "Promising, fix 4-6" };
      else if (req.feature === "hookcheck.public") body = { hook: { score: 3, reason: "Slow open" }, cliffhanger: { score: 2, reason: "Resolved" }, top_3_fixes: ["a", "b", "c"] };
      return { text: JSON.stringify(body), inputTokens: 10, outputTokens: 10, provider: id, model: req.model, latencyMs: 1 };
    }
    return { id, generate, generateStructured: (r, sc) => structuredVia(generate, r, sc) };
  }
  const gw = () =>
    createGateway({
      providers: { anthropic: provider("anthropic"), openai: provider("openai"), google: provider("google") },
      store: dbUsageStore(ctx.db),
      pricing: () => parsePricing({ models: [] }, 88),
    });

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    const a = await createAuthUser(ctx.client, "hw@test.local");
    const b = await createAuthUser(ctx.client, "w@test.local");
    const [ws] = await ctx.db.insert(s.workspaces).values({ name: "W", slug: "eval-ws" }).returning();
    await ctx.db.insert(s.members).values([
      { workspace_id: ws.id, user_id: a, role: "head_writer" },
      { workspace_id: ws.id, user_id: b, role: "writer" },
    ]);
    hw = { workspaceId: ws.id, userId: a, role: "head_writer" };
    writer = { workspaceId: ws.id, userId: b, role: "writer" };
    seriesId = (await createSeries({ userId: a }, ws, { concept: "Haveli secrets", genre: "revenge", language: "hi" }, ctx.db)).id;
    const [ep] = await ctx.db.insert(s.episodes).values({ series_id: seriesId, number: 5, status: "draft", beat: { ...batch1.beats[4], number: 5 } }).returning();
    epId = ep.id;
    // The draft was written by OpenAI (logged before the AI version was saved).
    await ctx.db.insert(s.llmCalls).values({ workspace_id: ws.id, feature: "script.draft", provider: "openai", model: "gpt-6.2-sol", status: "ok" });
    await saveVersion(ctx.db, { episodeId: epId, content: weakEpisode as ScriptContent, authorId: null, source: "ai", aiSharePct: 100, metadata: {} });
  });
  afterAll(async () => ctx?.client.end());

  it("evaluates a weak episode with a different model family and stores comments", async () => {
    calls.length = 0;
    const r = await evaluateEpisode({ workspaceId: hw.workspaceId, userId: hw.userId, episodeId: epId }, { gateway: gw(), database: ctx.db });
    expect(calls[0].feature).toBe("eval.episode");
    expect(calls[0].model).not.toMatch(/gpt/); // drafter was OpenAI → Google first
    expect(calls[0].model).toMatch(/gemini/);
    expect(calls[0].system).toContain("bookish");
    expect(calls[0].messages[0].content).toContain("अत्यंत मनोहर");
    const ev = (await latestEpisodeEvaluation(hw.workspaceId, epId, ctx.db))!;
    expect(ev.id).toBe(r.evaluation_id);
    expect(Object.keys(ev.scores.dimensions)).toHaveLength(10);
    expect(ev.scores.dimensions.hook.score).toBeLessThanOrEqual(4);
    expect(ev.scores.dimensions.cliffhanger.score).toBeLessThanOrEqual(4);
    expect(ev.scores.drafted_by).toBe("openai");
    expect(ev.model).toMatch(/^google:/);
    // the comment on a missing block is dropped
    expect(ev.comments.map((c) => c.block_id)).toEqual(["b3", "b6"]);
    expect(ev.overall).toBeGreaterThan(0);
    expect(ev.overall).toBeLessThan(5);
  });

  it("accepting a suggestion creates a mixed version; dismiss just closes it", async () => {
    const ev = (await latestEpisodeEvaluation(hw.workspaceId, epId, ctx.db))!;
    const [bookish, resolved] = ev.comments;
    const { version } = await actOnLineComment(writer, epId, ev.id, bookish.id, { action: "accept" }, ctx.db);
    const [v] = await ctx.db.select().from(s.scriptVersions).where(eq(s.scriptVersions.id, version!.id));
    expect(v.source).toBe("mixed");
    expect(v.version_no).toBe(2);
    expect(v.ai_share_pct).toBeLessThan(100);
    expect((v.content as ScriptContent).blocks.find((b) => b.id === "b3")).toMatchObject({ text: "आज तो दिन बड़ा मस्त लग रहा है।" });
    const [ep] = await ctx.db.select().from(s.episodes).where(eq(s.episodes.id, epId));
    expect(ep.current_version_id).toBe(v.id);
    await actOnLineComment(writer, epId, ev.id, resolved.id, { action: "dismiss" }, ctx.db);
    const after = (await latestEpisodeEvaluation(hw.workspaceId, epId, ctx.db))!;
    expect(after.comments.map((c) => c.status)).toEqual(["accepted", "dismissed"]);
    expect((await actOnLineComment(writer, epId, ev.id, bookish.id, { action: "accept" }, ctx.db).catch((e) => e)).code).toBe("CONFLICT");
  });

  it("series health is stored", async () => {
    await evaluateSeries({ workspaceId: hw.workspaceId, userId: hw.userId, seriesId }, { gateway: gw(), database: ctx.db });
    const ev = (await latestSeriesEvaluation(hw.workspaceId, seriesId, ctx.db))!;
    expect(ev.result.retention_risks[0].episode_range).toBe("4-6");
  });

  it("calibration computes agreement from human scores", async () => {
    expect((await saveHumanScores(writer, epId, { scores: {} }, ctx.db).catch((e) => e)).code).toBe("FORBIDDEN");
    const model = Object.fromEntries(Object.entries(weakResult.scores).map(([k, v]) => [k, v.score]));
    // agree on 8 of 10 (two dimensions off by 3)
    const human = { ...model, hook: model.hook + 3, producibility: model.producibility - 3 };
    await saveHumanScores(hw, epId, { scores: human }, ctx.db);
    const c = await calibration(hw.workspaceId, ctx.db);
    expect(c.report.episodes).toBe(1);
    expect(c.report.overall).toBeCloseTo(0.8);
    expect(c.report.per_dimension.hook.rate).toBe(0);
    expect(DIMENSION_KEYS.filter((k) => c.report.per_dimension[k].rate === 1)).toHaveLength(8);
  });

  it("the public hook check stores nothing", async () => {
    const before = (await ctx.db.select().from(s.evaluations)).length;
    const r = await hookCheckPublic({ text: "Meera: Aaj mausam accha hai.", language: "hinglish" }, { gateway: gw(), workspaceId: hw.workspaceId });
    expect(r.hook.score).toBe(3);
    expect((await ctx.db.select().from(s.evaluations)).length).toBe(before);
    expect(calls.at(-1)!.model).toMatch(/haiku|luna|flash/);
  });
});
