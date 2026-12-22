/** Public Hook Checker (rate limits, 24 h purge), demo leads, onboarding checklist and the sample series. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, count, eq, isNotNull, lt } from "drizzle-orm";
import type { z } from "zod";
import * as s from "@/db/schema";
import { createLead, getHookResult, purgePublicText, runHookCheck } from "@/lib/server/public-tools";
import { createPlatformProfile, loadSampleSeries, onboardingState, setOnboardingDismissed } from "@/lib/server/onboarding";
import { createSeries } from "@/lib/server/series";
import { assertSeriesSlot } from "@/lib/server/billing/entitlements";
import type { GenerateRequest } from "@/lib/server/llm/types";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

const HOOK = { hook: { score: 8, reason: "\"Thappad\" lands in 2 seconds" }, cliffhanger: { score: 6, reason: "Resolves too early" }, top_3_fixes: ["Cut the last line", "End on the report", "Open on the slap"] };

describe.skipIf(!hasTestDb)("public tools and onboarding", () => {
  let ctx: ReturnType<typeof testClient>;
  let owner: string;
  const requests: GenerateRequest[] = [];
  const gateway = {
    async generateStructured<T>(req: GenerateRequest, schema: z.ZodType<T>) {
      requests.push(req);
      return { data: schema.parse(HOOK), raw: { text: "", inputTokens: 1, outputTokens: 1, provider: "anthropic" as const, model: "m", latencyMs: 1 } };
    },
  };
  const input = { text: "INT. HAVELI - NIGHT\nMeera: Tum kaun ho?", language: "hinglish", episode_number: 10, paywall_episode: 11 };

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    owner = await createAuthUser(ctx.client, "owner@test.local");
  });
  afterAll(async () => ctx?.client.end());

  describe("hook checker", () => {
    it("scores an episode with its paywall position and stores the result", async () => {
      const r = await runHookCheck(input, { ip: "10.0.0.1", deviceId: "dev-a" }, { gateway, database: ctx.db });
      expect(r).toMatchObject({ hook: { score: 8 }, cliffhanger: { score: 6 }, remaining: 4 });
      expect(requests[0].feature).toBe("hookcheck.public");
      expect(requests[0].promptVersion).toBe("v2");
      expect(requests[0].messages[0].content).toContain("half-reveal");
      const shown = await getHookResult(r.id, ctx.db);
      expect(shown).toMatchObject({ hook: 8, cliffhanger: 6, overall: 7, detail: { top_3_fixes: HOOK.top_3_fixes } });
      // usage is charged to the internal public-tools workspace
      const [ws] = await ctx.db.select().from(s.workspaces).where(eq(s.workspaces.slug, "kissa-public-tools"));
      expect(ws.settings.system).toBe(true);
      expect(requests[0].workspaceId).toBe(ws.id);
    });

    it("allows 5 checks a day per IP, even from a new device", async () => {
      for (let i = 0; i < 4; i++) await runHookCheck(input, { ip: "10.0.0.1", deviceId: `dev-${i}` }, { gateway, database: ctx.db });
      const err = await runHookCheck(input, { ip: "10.0.0.1", deviceId: "dev-new" }, { gateway, database: ctx.db }).catch((e) => e);
      expect(err.code).toBe("RATE_LIMITED");
      expect(err.message).toMatch(/Sign up/);
    });

    it("allows 5 checks a day per device cookie, even from a new IP", async () => {
      for (let i = 0; i < 5; i++) await runHookCheck(input, { ip: `10.1.0.${i}`, deviceId: "dev-b" }, { gateway, database: ctx.db });
      const err = await runHookCheck(input, { ip: "10.9.9.9", deviceId: "dev-b" }, { gateway, database: ctx.db }).catch((e) => e);
      expect(err.code).toBe("RATE_LIMITED");
    });

    it("resets after 24 hours", async () => {
      const tomorrow = new Date(Date.now() + 24 * 3_600_000 + 60_000);
      const r = await runHookCheck(input, { ip: "10.0.0.1", deviceId: "dev-new", now: tomorrow }, { gateway, database: ctx.db });
      expect(r.remaining).toBe(4);
    });

    it("rejects a failed captcha without calling the model", async () => {
      vi.stubEnv("TURNSTILE_SECRET_KEY", "sec");
      const before = requests.length;
      const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ success: false }))) as unknown as typeof fetch;
      const err = await runHookCheck({ ...input, turnstile_token: "bad" }, { ip: "10.5.0.1", deviceId: "dev-c" }, { gateway, database: ctx.db, fetchImpl }).catch((e) => e);
      vi.unstubAllEnvs();
      expect(err.code).toBe("BAD_REQUEST");
      expect(requests.length).toBe(before);
    });

    it("rejects more than 2,500 graphemes", async () => {
      const err = await runHookCheck({ ...input, text: "a".repeat(2501) }, { ip: "10.6.0.1", deviceId: "dev-d" }, { gateway, database: ctx.db }).catch((e) => e);
      expect(err.name).toBe("ZodError");
    });

    it("deletes script text and fixes after 24 hours but keeps scores and language", async () => {
      const r = await runHookCheck(input, { ip: "10.7.0.1", deviceId: "dev-e" }, { gateway, database: ctx.db });
      expect(await purgePublicText(ctx.db, new Date(Date.now() + 23 * 3_600_000))).toBe(0);
      const purged = await purgePublicText(ctx.db, new Date(Date.now() + 25 * 3_600_000));
      expect(purged).toBeGreaterThan(0);
      const [row] = await ctx.db.select().from(s.publicUsage).where(eq(s.publicUsage.id, r.id));
      expect(row).toMatchObject({ script_text: null, result: null, hook_score: 8, cliffhanger_score: 6, language: "hinglish" });
      expect(row.purged_at).not.toBeNull();
      const [{ n }] = await ctx.db
        .select({ n: count() })
        .from(s.publicUsage)
        .where(and(isNotNull(s.publicUsage.script_text), lt(s.publicUsage.created_at, new Date(Date.now() + 3_600_000))));
      expect(n).toBe(0);
      expect((await getHookResult(r.id, ctx.db))?.detail).toBeNull();
      expect(await purgePublicText(ctx.db, new Date(Date.now() + 26 * 3_600_000))).toBe(0);
    });

    it("never stores the raw IP", async () => {
      const rows = await ctx.db.select({ ip: s.publicUsage.ip_hash }).from(s.publicUsage);
      expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.ip))).toBe(true);
    });
  });

  describe("demo leads", () => {
    const lead = { name: "Asha", email: "Asha@Studio.in", studio: "Chai Pictures", role: "Producer", platforms: ["Platform A"], monthly_series: "2-5", languages: ["hi", "ta"] };

    it("stores the lead and emails the founder", async () => {
      vi.stubEnv("FOUNDER_EMAIL", "founder@test.local");
      vi.stubEnv("RESEND_API_KEY", "re_test");
      const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
      const r = await createLead(lead, { ip: "10.8.0.1" }, { database: ctx.db, fetchImpl });
      vi.unstubAllEnvs();
      expect(r.notified).toBe(true);
      const [row] = await ctx.db.select().from(s.leads).where(eq(s.leads.id, r.id));
      expect(row).toMatchObject({ email: "asha@studio.in", studio: "Chai Pictures", languages: ["hi", "ta"] });
      expect(row.notified_at).not.toBeNull();
      const [url, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0];
      expect(url).toBe("https://api.resend.com/emails");
      expect(JSON.parse(String(init.body))).toMatchObject({ to: ["founder@test.local"], reply_to: "asha@studio.in" });
    });

    it("rejects bots and repeat submissions", async () => {
      expect(await createLead({ ...lead, website: "spam" }, { ip: "10.8.0.2" }, { database: ctx.db }).catch((e) => e.name)).toBe("ZodError");
      await createLead(lead, { ip: "10.8.0.1" }, { database: ctx.db });
      await createLead(lead, { ip: "10.8.0.1" }, { database: ctx.db });
      expect((await createLead(lead, { ip: "10.8.0.1" }, { database: ctx.db }).catch((e) => e)).code).toBe("RATE_LIMITED");
    });
  });

  describe("onboarding", () => {
    let ws: typeof s.workspaces.$inferSelect;

    beforeAll(async () => {
      [ws] = await ctx.db.insert(s.workspaces).values({ name: "W", slug: "onb-ws", plan: "writer" }).returning();
      await ctx.db.insert(s.members).values({ workspace_id: ws.id, user_id: owner, role: "owner" });
    });

    it("starts empty and records steps as they are done", async () => {
      let v = await onboardingState(ws.id, ctx.db);
      expect(v).toMatchObject({ done: 0, total: 6, next: "profile", dismissed: false });
      await createPlatformProfile({ userId: owner }, ws.id, { name: "Standard", episode_seconds_min: 75, episode_seconds_max: 105, episode_count: 60, paywall_episode: 11 }, ctx.db);
      const series = await createSeries({ userId: owner }, ws, { concept: "Ek bahu ka badla", genre: "revenge", language: "hi" }, ctx.db);
      v = await onboardingState(ws.id, ctx.db);
      expect(v).toMatchObject({ done: 2, next: "bible", seriesId: series.id });
      const [row] = await ctx.db.select({ settings: s.workspaces.settings }).from(s.workspaces).where(eq(s.workspaces.id, ws.id));
      expect(Object.keys(row.settings.onboarding?.steps ?? {}).sort()).toEqual(["profile", "series"]);
    });

    it("rejects a duplicate profile name", async () => {
      const err = await createPlatformProfile({ userId: owner }, ws.id, { name: "Standard", episode_seconds_min: 75, episode_seconds_max: 105, episode_count: 60, paywall_episode: 11 }, ctx.db).catch((e) => e);
      expect(err.code).toBe("CONFLICT");
    });

    it("loads the sample series without model calls, outside plan limits and the checklist", async () => {
      const before = await ctx.db.select({ n: count() }).from(s.llmCalls);
      const r = await loadSampleSeries({ userId: owner }, ws, ctx.db);
      expect(r.created).toBe(true);
      const eps = await ctx.db.select().from(s.episodes).where(eq(s.episodes.series_id, r.seriesId));
      expect(eps).toHaveLength(12);
      expect(eps.every((e) => typeof (e.scores as { hook_score?: number }).hook_score === "number")).toBe(true);
      const ep1 = eps.find((e) => e.number === 1)!;
      expect(ep1.current_version_id).not.toBeNull();
      const [bible] = await ctx.db.select().from(s.bibles).where(eq(s.bibles.series_id, r.seriesId));
      expect(Object.keys(bible.sections as object)).toContain("premise");
      const chars = await ctx.db.select({ n: count() }).from(s.characters).where(eq(s.characters.series_id, r.seriesId));
      expect(chars[0].n).toBeGreaterThan(0);
      expect(await ctx.db.select({ n: count() }).from(s.llmCalls)).toEqual(before);
      // idempotent
      expect((await loadSampleSeries({ userId: owner }, ws, ctx.db)).created).toBe(false);
      // the sample doesn't tick the user's own bible/beats/draft steps
      const v = await onboardingState(ws.id, ctx.db);
      expect(v.sampleSeriesId).toBe(r.seriesId);
      expect(v.steps.find((st) => st.key === "beats")?.done).toBe(false);
      expect(v.seriesId).not.toBe(r.seriesId);
      // writer plan allows 3 active series; the sample doesn't use one (1 real series so far)
      await createSeries({ userId: owner }, ws, { concept: "Doosri kahani, ek naya badla", genre: "revenge", language: "hi" }, ctx.db);
      await createSeries({ userId: owner }, ws, { concept: "Teesri kahani, ek aur badla", genre: "revenge", language: "hi" }, ctx.db);
      expect((await assertSeriesSlot(ws.id, ctx.db).catch((e) => e)).code).toBe("PLAN_LIMIT");
    });

    it("ticks beats once a real series has a scored map", async () => {
      const [real] = await ctx.db.select().from(s.series).where(and(eq(s.series.workspace_id, ws.id), eq(s.series.concept, "Ek bahu ka badla")));
      await ctx.db.update(s.bibles).set({ sections: { premise: { premise: "x" } } }).where(eq(s.bibles.series_id, real.id));
      await ctx.db.insert(s.episodes).values({ series_id: real.id, number: 1, beat: { number: 1 }, scores: { hook_score: 8 } });
      const v = await onboardingState(ws.id, ctx.db);
      expect(v.steps.filter((st) => st.done).map((st) => st.key)).toEqual(["profile", "series", "bible", "beats"]);
      expect(v.next).toBe("draft");
    });

    it("can be hidden and shown again", async () => {
      await setOnboardingDismissed({ userId: owner }, ws.id, true, ctx.db);
      expect((await onboardingState(ws.id, ctx.db)).dismissed).toBe(true);
      await setOnboardingDismissed({ userId: owner }, ws.id, false, ctx.db);
      const [row] = await ctx.db.select({ settings: s.workspaces.settings }).from(s.workspaces).where(eq(s.workspaces.id, ws.id));
      expect(row.settings.onboarding).toMatchObject({ dismissed: false });
      expect(row.settings.onboarding?.sample_series_id).toBeTruthy();
    });
  });
});
