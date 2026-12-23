import "server-only";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { auditLog, creditLedger, series, workspaces } from "@/db/schema";
import type { WorkspaceSettings } from "@/db/schema";
import { PLANS } from "@/lib/billing/plans";
import { FLAGS } from "@/lib/flags";
import { audit } from "./audit";
import { grant } from "./credits";
import { db as defaultDb, sql as rawSql, type DB } from "./db";
import { AppError } from "./errors";
import { boss, JOB_NAMES, type JobName } from "./jobs";
import { FEATURE_KEYS, PROVIDER_IDS } from "./llm/types";
import { loadPricing } from "./llm/pricing";
import { loadTtsPricing } from "./tts/pricing";
import { logger } from "./logger";

interface Admin {
  userId: string;
  email: string;
}

async function rows<T>(database: DB, q: ReturnType<typeof sql>): Promise<T[]> {
  const r = await database.execute(q);
  return (Array.isArray(r) ? r : (r as unknown as { rows: T[] }).rows) as T[];
}

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------

export async function listWorkspacesAdmin(database: DB = defaultDb(), now = new Date()) {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return rows<{
    id: string;
    name: string;
    slug: string;
    plan: string;
    created_at: string;
    trial_ends_at: string | null;
    seats: number;
    series: number;
    balance_ms: number;
    usage_ms_mtd: number;
    llm_paise_mtd: number;
    tts_paise_mtd: number;
  }>(
    database,
    sql`select w.id, w.name, w.slug, w.plan, w.created_at, w.trial_ends_at,
          (select count(*) from members m where m.workspace_id = w.id)::int as seats,
          (select count(*) from series s where s.workspace_id = w.id and s.deleted_at is null)::int as series,
          w.credit_balance_ms::bigint as balance_ms,
          coalesce((select sum(-delta_ms) from credit_ledger l where l.workspace_id = w.id and l.reason = 'usage' and l.created_at >= ${monthStart.toISOString()}::timestamptz), 0)::bigint as usage_ms_mtd,
          coalesce((select sum(cost_paise) from llm_calls c where c.workspace_id = w.id and c.created_at >= ${monthStart.toISOString()}::timestamptz), 0)::bigint as llm_paise_mtd,
          coalesce((select sum(cost_paise) from tts_calls c where c.workspace_id = w.id and c.created_at >= ${monthStart.toISOString()}::timestamptz), 0)::bigint as tts_paise_mtd
        from workspaces w
        order by w.created_at desc
        limit 500`,
  );
}

/**
 * Read-only view of a workspace for support ("impersonate"). Every open is audited in the
 * workspace's own log so its owners can see who looked.
 */
export async function impersonateWorkspace(admin: Admin, workspaceId: string, database: DB = defaultDb()) {
  if (!z.uuid().safeParse(workspaceId).success) throw new AppError("NOT_FOUND", "Workspace not found");
  const [ws] = await database.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  if (!ws) throw new AppError("NOT_FOUND", "Workspace not found");
  await audit({ workspaceId, actorId: admin.userId, action: "admin.impersonated", target: { type: "workspace", id: workspaceId }, payload: { admin_email: admin.email, mode: "read_only" } }, database);
  const team = await rows<{ id: string; role: string; email: string | null; created_at: string }>(
    database,
    sql`select m.id, m.role, u.email, m.created_at from members m left join auth.users u on u.id = m.user_id where m.workspace_id = ${workspaceId} order by m.created_at`,
  );
  const seriesRows = await database
    .select({ id: series.id, title: series.title, concept: series.concept, language: series.language, status: series.status, created_at: series.created_at })
    .from(series)
    .where(eq(series.workspace_id, workspaceId))
    .orderBy(desc(series.created_at))
    .limit(50);
  const ledger = await database.select().from(creditLedger).where(eq(creditLedger.workspace_id, workspaceId)).orderBy(desc(creditLedger.created_at)).limit(30);
  const recent = await database
    .select({ action: auditLog.action, actor_id: auditLog.actor_id, created_at: auditLog.created_at, target_type: auditLog.target_type })
    .from(auditLog)
    .where(eq(auditLog.workspace_id, workspaceId))
    .orderBy(desc(auditLog.created_at))
    .limit(30);
  return { workspace: ws, members: team, series: seriesRows, ledger, audit: recent };
}

export const grantCreditsInput = z.object({
  minutes: z.number().positive().max(100_000),
  reason: z.string().trim().min(3).max(300),
});

/** Ledger adjustment (positive) with a reason, audited. */
export async function adminGrantCredits(admin: Admin, workspaceId: string, raw: unknown, database: DB = defaultDb()) {
  const input = grantCreditsInput.parse(raw);
  const [ws] = await database.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId));
  if (!ws) throw new AppError("NOT_FOUND", "Workspace not found");
  const ms = Math.round(input.minutes * 60_000);
  const ref = `admin:${randomUUID()}`;
  await grant({ workspaceId, ms, reason: "adjustment", ref, note: `${input.reason} (by ${admin.email})` }, database);
  await audit({ workspaceId, actorId: admin.userId, action: "admin.credits_granted", target: { type: "workspace", id: workspaceId }, payload: { ms, reason: input.reason, ref, admin_email: admin.email } }, database);
  return { ms, ref };
}

async function patchSettings(workspaceId: string, database: DB, patch: (s: WorkspaceSettings) => WorkspaceSettings) {
  return database.transaction(async (tx) => {
    const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId)).for("update");
    if (!ws) throw new AppError("NOT_FOUND", "Workspace not found");
    const next = patch(ws.settings);
    await tx.update(workspaces).set({ settings: next }).where(eq(workspaces.id, workspaceId));
    return next;
  });
}

export const flagInput = z.object({ flag: z.enum(FLAGS), enabled: z.boolean() });

export async function adminSetFlag(admin: Admin, workspaceId: string, raw: unknown, database: DB = defaultDb()) {
  const input = flagInput.parse(raw);
  const next = await patchSettings(workspaceId, database, (s) => ({ ...s, flags: { ...(s.flags ?? {}), [input.flag]: input.enabled } }));
  await audit({ workspaceId, actorId: admin.userId, action: "admin.flag_set", target: { type: "workspace", id: workspaceId }, payload: { ...input, admin_email: admin.email } }, database);
  return next.flags;
}

export const routingInput = z.object({
  routing: z.partialRecord(z.enum(FEATURE_KEYS), z.array(z.object({ provider: z.enum(PROVIDER_IDS), model: z.string().trim().min(1).max(120) })).min(1).max(4)),
});

/** Per-workspace model routing overrides (settings.routing). An empty object clears them. */
export async function adminSetRouting(admin: Admin, workspaceId: string, raw: unknown, database: DB = defaultDb()) {
  const input = routingInput.parse(raw);
  const routing = Object.fromEntries(Object.entries(input.routing).filter(([, v]) => v && v.length));
  const next = await patchSettings(workspaceId, database, (s) => ({ ...s, routing }));
  await audit({ workspaceId, actorId: admin.userId, action: "admin.routing_set", target: { type: "workspace", id: workspaceId }, payload: { features: Object.keys(routing), admin_email: admin.email } }, database);
  return next.routing ?? {};
}

/** Read-only view of every pricing table the app charges or costs with. */
export function pricingConfig(usdInr = Number(process.env.USD_INR_RATE ?? 88)) {
  const lipsync = JSON.parse(readFileSync(path.join(process.cwd(), "config", "lipsync-pricing.json"), "utf8")) as unknown;
  return { plans: PLANS, llm: loadPricing(usdInr), tts: loadTtsPricing(usdInr), lipsync, usd_inr: usdInr };
}

// ---------------------------------------------------------------------------
// Job health (pg-boss)
// ---------------------------------------------------------------------------

export interface QueueHealth {
  name: string;
  queued: number;
  active: number;
  failed_24h: number;
  completed_24h: number;
  avg_ms_24h: number | null;
}

export async function jobHealth(): Promise<{ queues: QueueHealth[]; failed: { id: string; name: string; error: string; failed_at: string; retry_count: number; workspace_id: string | null }[] }> {
  const q = await rawSql()<{ name: string; queued: number; active: number; failed_24h: number; completed_24h: number; avg_ms: number | null }[]>`
    select name,
      count(*) filter (where state in ('created', 'retry'))::int as queued,
      count(*) filter (where state = 'active')::int as active,
      count(*) filter (where state = 'failed' and completed_on > now() - interval '24 hours')::int as failed_24h,
      count(*) filter (where state = 'completed' and completed_on > now() - interval '24 hours')::int as completed_24h,
      (avg(extract(epoch from (completed_on - started_on)) * 1000) filter (where state = 'completed' and completed_on > now() - interval '24 hours' and started_on is not null))::float as avg_ms
    from pgboss.job group by name`;
  const byName = new Map(q.map((r) => [r.name, r]));
  const queues = JOB_NAMES.map((name) => {
    const r = byName.get(name);
    return { name, queued: r?.queued ?? 0, active: r?.active ?? 0, failed_24h: r?.failed_24h ?? 0, completed_24h: r?.completed_24h ?? 0, avg_ms_24h: r?.avg_ms == null ? null : Math.round(r.avg_ms) };
  });
  const failed = await rawSql()<{ id: string; name: string; output: unknown; completed_on: string; retry_count: number; data: Record<string, unknown> | null }[]>`
    select id, name, output, completed_on, retry_count, data from pgboss.job where state = 'failed' order by completed_on desc nulls last limit 50`;
  return {
    queues,
    failed: failed.map((f) => ({
      id: f.id,
      name: f.name,
      error: errorText(f.output).slice(0, 500),
      failed_at: f.completed_on,
      retry_count: f.retry_count,
      workspace_id: typeof f.data?.workspaceId === "string" ? f.data.workspaceId : null,
    })),
  };
}

function errorText(output: unknown): string {
  if (!output) return "";
  if (typeof output === "string") return output;
  const o = output as { message?: string; value?: { message?: string } };
  return o.message ?? o.value?.message ?? JSON.stringify(output);
}

export const retryInput = z.object({ name: z.enum(JOB_NAMES), id: z.uuid() });

export async function retryFailedJob(admin: Admin, raw: unknown, deps: { retry?: (name: JobName, id: string) => Promise<unknown>; database?: DB } = {}) {
  const input = retryInput.parse(raw);
  const retry = deps.retry ?? (async (name: JobName, id: string) => (await boss()).retry(name, id));
  await retry(input.name, input.id);
  await audit({ workspaceId: null, actorId: admin.userId, action: "admin.job_retried", target: { type: "job", id: input.id }, payload: { name: input.name, admin_email: admin.email } }, deps.database ?? defaultDb());
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Daily founder digest
// ---------------------------------------------------------------------------

export interface Digest {
  since: string;
  signups: number;
  new_workspaces: number;
  paid_conversions: number;
  failed_jobs: number;
  llm_paise: number;
  tts_paise: number;
  revenue_paise: number;
  open_takedowns: number;
  overdue_takedowns: number;
}

export async function buildDigest(database: DB = defaultDb(), now = new Date(), deps: { failedJobs?: (since: Date) => Promise<number> } = {}): Promise<Digest> {
  const since = new Date(now.getTime() - 24 * 3_600_000);
  const [r] = await rows<Omit<Digest, "since" | "failed_jobs">>(
    database,
    sql`select
      (select count(*) from auth.users where created_at >= ${since.toISOString()}::timestamptz)::int as signups,
      (select count(*) from workspaces where created_at >= ${since.toISOString()}::timestamptz and coalesce((settings->>'system')::boolean, false) = false)::int as new_workspaces,
      (select count(distinct workspace_id) from invoices where created_at >= ${since.toISOString()}::timestamptz and razorpay_subscription_id is not null
         and not exists (select 1 from invoices i2 where i2.workspace_id = invoices.workspace_id and i2.razorpay_subscription_id is not null and i2.created_at < ${since.toISOString()}::timestamptz))::int as paid_conversions,
      coalesce((select sum(cost_paise) from llm_calls where created_at >= ${since.toISOString()}::timestamptz), 0)::bigint as llm_paise,
      coalesce((select sum(cost_paise) from tts_calls where created_at >= ${since.toISOString()}::timestamptz), 0)::bigint as tts_paise,
      coalesce((select sum(taxable_paise) from invoices where created_at >= ${since.toISOString()}::timestamptz), 0)::bigint as revenue_paise,
      (select count(*) from takedown_requests where status = 'open')::int as open_takedowns,
      (select count(*) from takedown_requests where status = 'open' and sla_due_at < ${now.toISOString()}::timestamptz)::int as overdue_takedowns`,
  );
  const failedJobs = deps.failedJobs ?? (async (s: Date) => {
    const [x] = await rawSql()<{ n: number }[]>`select count(*)::int as n from pgboss.job where state = 'failed' and completed_on >= ${s.toISOString()}::timestamptz`;
    return x?.n ?? 0;
  });
  return {
    since: since.toISOString(),
    signups: r.signups,
    new_workspaces: r.new_workspaces,
    paid_conversions: r.paid_conversions,
    failed_jobs: await failedJobs(since).catch(() => -1),
    llm_paise: Number(r.llm_paise),
    tts_paise: Number(r.tts_paise),
    revenue_paise: Number(r.revenue_paise),
    open_takedowns: r.open_takedowns,
    overdue_takedowns: r.overdue_takedowns,
  };
}

const inr = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export function digestText(d: Digest, appUrl = process.env.APP_URL ?? "") {
  const spend = d.llm_paise + d.tts_paise;
  return [
    `Kissa Studio: last 24 hours`,
    ``,
    `New sign-ups: ${d.signups} (${d.new_workspaces} new workspaces)`,
    `Paid conversions: ${d.paid_conversions}`,
    `Failed jobs: ${d.failed_jobs < 0 ? "unknown" : d.failed_jobs}`,
    `AI spend: ${inr(spend)} (LLM ${inr(d.llm_paise)}, TTS ${inr(d.tts_paise)}) vs revenue ${inr(d.revenue_paise)} excl. GST`,
    `Open takedowns: ${d.open_takedowns}${d.overdue_takedowns ? ` (${d.overdue_takedowns} past the 2-hour SLA)` : ""}`,
    ``,
    `KPIs: ${appUrl}/admin/kpis · Jobs: ${appUrl}/admin/jobs · Takedowns: ${appUrl}/admin/takedowns`,
  ].join("\n");
}

/** Job 'admin.digest': email the founder. Returns the digest (and whether it was sent). */
export async function sendDigest(database: DB = defaultDb(), now = new Date(), fetchImpl: typeof fetch = fetch) {
  const d = await buildDigest(database, now);
  const to = process.env.FOUNDER_EMAIL;
  const key = process.env.RESEND_API_KEY;
  if (!to || !key) return { digest: d, sent: false };
  const res = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.INVITE_FROM_EMAIL ?? "Kissa Studio <alerts@kissa.studio>",
      to: [to],
      subject: `Kissa daily: ${d.signups} sign-ups, ${d.paid_conversions} paid, ${d.failed_jobs} failed jobs${d.open_takedowns ? `, ${d.open_takedowns} takedowns open` : ""}`,
      text: digestText(d),
    }),
  }).catch((err) => {
    logger.warn({ err }, "digest email failed");
    return null;
  });
  return { digest: d, sent: !!res?.ok };
}

