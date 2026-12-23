/** KPI views on seeded data, cost per series, admin console actions, digest, admin route protection. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/db/schema";
import { kpiReport } from "@/lib/server/kpis";
import { adminGrantCredits, adminSetFlag, adminSetRouting, buildDigest, impersonateWorkspace, retryFailedJob } from "@/lib/server/admin";
import { setAnalyticsSink, type AnalyticsSink } from "@/lib/server/analytics";
import { createSeries } from "@/lib/server/series";
import { withCostContext } from "@/lib/server/cost-context";
import { createGateway } from "@/lib/server/llm/gateway";
import { dbUsageStore } from "@/lib/server/llm/store";
import { parsePricing } from "@/lib/server/llm/pricing";
import { structuredVia } from "@/lib/server/llm/providers/base";
import type { GenerateResult, LLMProvider, ProviderRequest } from "@/lib/server/llm/types";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

const HOUR = 3_600_000;

describe.skipIf(!hasTestDb)("kpis and admin", () => {
  let ctx: ReturnType<typeof testClient>;
  let owner: string;
  let ws: typeof s.workspaces.$inferSelect;
  let seriesId: string;
  const admin = { userId: "00000000-0000-4000-8000-000000000001", email: "ops@kissa.test" };

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    owner = await createAuthUser(ctx.client, "owner@test.local");
    const now = Date.now();
    await ctx.client`update auth.users set created_at = ${new Date(now - 2 * HOUR).toISOString()}::timestamptz where id = ${owner}`;
    [ws] = await ctx.db.insert(s.workspaces).values({ name: "Chai Pictures", slug: "chai", plan: "studio" }).returning();
    await ctx.db.insert(s.members).values({ workspace_id: ws.id, user_id: owner, role: "owner" });
    const series = await createSeries({ userId: owner }, ws, { concept: "Ek bahu ka badla, saas ke khilaaf", genre: "revenge", language: "hi" }, ctx.db);
    seriesId = series.id;
    const db = ctx.db;

    // Beat map scored 1 hour after sign-up.
    const eps = await db
      .insert(s.episodes)
      .values([1, 2, 3].map((n) => ({ series_id: seriesId, number: n, beat: { number: n }, scores: { hook_score: 8, scored_at: new Date(now - HOUR + n * 1000).toISOString() }, status: "approved" as const })))
      .returning();
    // Two AI drafts approved (one after a round of changes), one human draft approved.
    for (const [i, ep] of eps.entries()) {
      const [v] = await db
        .insert(s.scriptVersions)
        .values({ episode_id: ep.id, version_no: 1, content: { blocks: [] }, language: "hi", source: i < 2 ? "ai" : "human", ai_share_pct: i < 2 ? 80 : 0 })
        .returning();
      await db.update(s.episodes).set({ current_version_id: v.id }).where(eq(s.episodes.id, ep.id));
    }
    await db.insert(s.auditLog).values({ workspace_id: ws.id, actor_id: owner, action: "episode.request_changes", target_type: "episode", target_id: eps[1].id });

    // Translation: 3 approved lines, one of them edited by a person.
    const [loc] = await db.insert(s.localizations).values({ series_id: seriesId, target_language: "ta" }).returning();
    await db.insert(s.translatedLines).values([
      { localization_id: loc.id, episode_id: eps[0].id, block_id: "b1", source_text: "a", target_text: "x", status: "approved" },
      { localization_id: loc.id, episode_id: eps[0].id, block_id: "b2", source_text: "b", target_text: "y", status: "approved" },
      { localization_id: loc.id, episode_id: eps[0].id, block_id: "b3", source_text: "c", target_text: "z", status: "approved", edited_at: new Date() },
      { localization_id: loc.id, episode_id: eps[0].id, block_id: "b4", source_text: "d", target_text: "w", status: "draft" },
    ]);

    // Money: a 10-minute pack sold for ₹500; usage 2 AI-dub minutes + 1 human-QA minute.
    await db.insert(s.invoices).values({ workspace_id: ws.id, amount_paise: 59000, taxable_paise: 50000, gst_paise: 9000, razorpay_order_id: "order_1", razorpay_payment_id: "pay_1" });
    await db.insert(s.creditLedger).values([
      { workspace_id: ws.id, delta_ms: 600_000, reason: "purchase", ref: "pay_1", balance_after_ms: 600_000 },
      { workspace_id: ws.id, delta_ms: -120_000, reason: "usage", tier: "dub_ai", balance_after_ms: 480_000 },
      { workspace_id: ws.id, delta_ms: -160_000, reason: "usage", tier: "dub_human_qa", balance_after_ms: 320_000 },
    ]);
    // Costs: LLM ₹13 (₹3 of it translation), TTS ₹30, dub vendor ₹15.
    await db.insert(s.llmCalls).values([
      { workspace_id: ws.id, feature: "script.draft", provider: "anthropic", model: "m", cost_paise: 1000, status: "ok", series_id: seriesId },
      { workspace_id: ws.id, feature: "loc.translate", provider: "anthropic", model: "m", cost_paise: 300, status: "ok", series_id: seriesId },
    ]);
    await db.insert(s.ttsCalls).values({ workspace_id: ws.id, provider: "elevenlabs", model: "m", cost_paise: 3000, status: "ok", series_id: seriesId });
    const [a1] = await db.insert(s.mediaAssets).values({ workspace_id: ws.id, series_id: seriesId, kind: "video", storage_key: "k1", mime: "video/mp4", bytes: 1 }).returning();
    const [a2] = await db.insert(s.mediaAssets).values({ workspace_id: ws.id, series_id: seriesId, kind: "video", storage_key: "k2", mime: "video/mp4", bytes: 1 }).returning();
    await db.insert(s.dubJobs).values([
      { workspace_id: ws.id, episode_id: eps[0].id, localization_id: loc.id, status: "done", cost_paise: 1500, output_asset_id: a1.id },
      { workspace_id: ws.id, episode_id: eps[1].id, localization_id: loc.id, status: "done", cost_paise: 0, output_asset_id: a2.id },
    ]);
    await db.insert(s.complianceManifests).values({ asset_id: a1.id, label_applied: true, metadata_embedded: true });
    // Takedowns: one handled in 1 hour, one in 3 hours.
    const t0 = new Date(now - 5 * HOUR);
    await db.insert(s.takedownRequests).values([
      { complainant_name: "A", complainant_email: "a@x.test", reason: "deepfake", received_at: t0, sla_due_at: new Date(t0.getTime() + 2 * HOUR), actioned_at: new Date(t0.getTime() + HOUR), status: "actioned" },
      { complainant_name: "B", complainant_email: "b@x.test", reason: "deepfake", received_at: t0, sla_due_at: new Date(t0.getTime() + 2 * HOUR), actioned_at: new Date(t0.getTime() + 3 * HOUR), status: "actioned" },
      { complainant_name: "C", complainant_email: "c@x.test", reason: "deepfake" },
    ]);
  });
  afterAll(async () => ctx?.client.end());

  it("computes activation, quality and compliance KPIs from the views", async () => {
    const k = await kpiReport(ctx.db);
    expect(k.activation.activated).toBe(1);
    expect(Math.round(k.activation.median_minutes!)).toBe(60);
    expect(k.quality).toMatchObject({ ai_approved: 2, ai_approved_first_round: 1, ai_first_round_pct: 50, lines_approved: 3, lines_unedited: 2, lines_unedited_pct: 66.7 });
    expect(k.compliance).toMatchObject({ exports: 2, exports_with_manifest: 1, manifest_pct: 50, takedowns_closed: 2, takedowns_on_time: 1, takedown_sla_pct: 50, takedowns_open: 1 });
  });

  it("computes gross margin per dubbed minute from the ledger and cost rows", async () => {
    const k = await kpiReport(ctx.db);
    expect(k.price_per_credit_minute_paise).toBe(5000); // ₹500 / 10 credit-minutes
    const m = k.economics[0];
    expect(m.dubbed_minutes).toBe(3); // 2 AI + 1 human-QA (weighted 2.67x)
    expect(m.credit_minutes).toBeCloseTo(4.67, 2);
    expect(m.loc_revenue_paise).toBe(23333);
    expect(m.loc_cost_paise).toBe(3000 + 1500 + 300);
    expect(m.vendor_cost_per_min_paise).toBe(1600);
    expect(m.margin_per_min_paise).toBe(Math.round((23333 - 4800) / 3));
    expect(m.revenue_paise).toBe(50000);
    expect(m.gross_margin_pct).toBe(88.4); // (50000 − 1300 − 3000 − 1500) / 50000
    expect(k.usage.by_workspace_month[0]).toMatchObject({ name: "Chai Pictures", dubbed_minutes: 3 });
    expect(k.series_cost[0]).toMatchObject({ series_id: seriesId, llm_paise: 1300, tts_paise: 3000, episodes: 3, per_episode_paise: 1433 });
  });

  it("tags LLM cost rows with the job's series", async () => {
    async function generate(req: ProviderRequest): Promise<GenerateResult> {
      return { text: JSON.stringify({ ok: true }), inputTokens: 1000, outputTokens: 1000, provider: "anthropic", model: req.model, latencyMs: 1 };
    }
    const provider: LLMProvider = { id: "anthropic", generate, generateStructured: (r, sc) => structuredVia(generate, r, sc) };
    const gw = createGateway({ providers: { anthropic: provider, openai: { ...provider, id: "openai" }, google: { ...provider, id: "google" } }, store: dbUsageStore(ctx.db), pricing: () => parsePricing({ models: [] }, 88) });
    const schema = z.object({ ok: z.boolean() });
    const req = { feature: "script.summary" as const, messages: [{ role: "user" as const, content: "x" }], maxTokens: 10, workspaceId: ws.id, promptId: "p", promptVersion: "v1" };
    await withCostContext({ seriesId }, () => gw.generateStructured(req, schema));
    await gw.generateStructured(req, schema);
    const rows = await ctx.db.select({ series_id: s.llmCalls.series_id }).from(s.llmCalls).where(eq(s.llmCalls.feature, "script.summary"));
    expect(rows.map((r) => r.series_id).sort()).toEqual([seriesId, null].sort());
  });

  it("opens a workspace read-only and records it in the workspace's audit log", async () => {
    const v = await impersonateWorkspace(admin, ws.id, ctx.db);
    expect(v.members[0]).toMatchObject({ email: "owner@test.local", role: "owner" });
    expect(v.series).toHaveLength(1);
    const [row] = await ctx.db.select().from(s.auditLog).where(eq(s.auditLog.action, "admin.impersonated"));
    expect(row).toMatchObject({ workspace_id: ws.id, actor_id: admin.userId, payload: { admin_email: "ops@kissa.test", mode: "read_only" } });
    expect((await impersonateWorkspace(admin, "nope", ctx.db).catch((e) => e)).code).toBe("NOT_FOUND");
  });

  it("grants credits with a reason, sets flags and routing", async () => {
    const before = (await ctx.db.select().from(s.workspaces).where(eq(s.workspaces.id, ws.id)))[0].credit_balance_ms;
    await adminGrantCredits(admin, ws.id, { minutes: 15, reason: "Make-good for failed dub" }, ctx.db);
    const [after] = await ctx.db.select().from(s.workspaces).where(eq(s.workspaces.id, ws.id));
    expect(after.credit_balance_ms - before).toBe(900_000);
    const [l] = await ctx.db.select().from(s.creditLedger).where(eq(s.creditLedger.reason, "adjustment"));
    expect(l.note).toContain("Make-good for failed dub");
    expect((await adminGrantCredits(admin, ws.id, { minutes: 5, reason: "" }, ctx.db).catch((e) => e)).name).toBe("ZodError");

    expect(await adminSetFlag(admin, ws.id, { flag: "regional_v1", enabled: true }, ctx.db)).toMatchObject({ regional_v1: true });
    expect((await adminSetFlag(admin, ws.id, { flag: "made_up", enabled: true }, ctx.db).catch((e) => e)).name).toBe("ZodError");

    const routing = await adminSetRouting(admin, ws.id, { routing: { "script.draft": [{ provider: "openai", model: "gpt-x" }] } }, ctx.db);
    expect(routing).toEqual({ "script.draft": [{ provider: "openai", model: "gpt-x" }] });
    expect((await adminSetRouting(admin, ws.id, { routing: { "script.draft": [{ provider: "acme", model: "m" }] } }, ctx.db).catch((e) => e)).name).toBe("ZodError");
    const [w] = await ctx.db.select().from(s.workspaces).where(eq(s.workspaces.id, ws.id));
    expect(w.settings.flags?.regional_v1).toBe(true);
    expect(Object.keys(w.settings.routing ?? {})).toEqual(["script.draft"]);
    const actions = (await ctx.db.select({ a: s.auditLog.action }).from(s.auditLog).where(sql`${s.auditLog.action} like 'admin.%'`)).map((r) => r.a);
    expect(actions).toEqual(expect.arrayContaining(["admin.credits_granted", "admin.flag_set", "admin.routing_set"]));
  });

  it("retries a failed job", async () => {
    const retry = vi.fn(async () => ({}));
    await retryFailedJob(admin, { name: "dub.episode", id: "0196b6a4-1111-7000-8000-000000000001" }, { retry, database: ctx.db });
    expect(retry).toHaveBeenCalledWith("dub.episode", "0196b6a4-1111-7000-8000-000000000001");
    expect((await retryFailedJob(admin, { name: "nope", id: "x" }, { retry, database: ctx.db }).catch((e) => e)).name).toBe("ZodError");
  });

  it("builds the founder digest", async () => {
    const d = await buildDigest(ctx.db, new Date(), { failedJobs: async () => 2 });
    expect(d).toMatchObject({ new_workspaces: 1, failed_jobs: 2, llm_paise: 1300, tts_paise: 3000, revenue_paise: 50000, open_takedowns: 1, overdue_takedowns: 0 });
  });

  it("sends product events without script text", async () => {
    const events: Parameters<AnalyticsSink["capture"]>[0][] = [];
    setAnalyticsSink({ capture: (e) => void events.push(e) });
    await createSeries({ userId: owner }, ws, { concept: "GUPT KAHANI: ek raja ka beta", genre: "revenge", language: "hi" }, ctx.db);
    setAnalyticsSink(undefined);
    expect(events.map((e) => e.event)).toEqual(["series_created"]);
    expect(events[0].groups).toEqual({ workspace: ws.id });
    expect(JSON.stringify(events)).not.toContain("GUPT");
  });
});
