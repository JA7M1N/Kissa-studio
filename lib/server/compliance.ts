import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, ilike, isNull, lte, or, sql } from "drizzle-orm";
import { auditLog, localizations, mediaAssets, members, series as seriesTable, takedownRequests } from "@/db/schema";
import { can } from "@/lib/authz";
import { assetIdFromRef, makeDeclaration, ESCALATE_WITHIN_MS, slaDueAt, slaState, TAKEDOWN_DECLARATION, TAKEDOWN_REASON_LABELS, takedownInput } from "@/lib/compliance";
import { audit } from "./audit";
import { db as defaultDb, type DB } from "./db";
import type { Actor } from "./editor";
import { env } from "./env";
import { AppError } from "./errors";
import { enqueue } from "./jobs";
import { logger } from "./logger";
import { storage as defaultStorage, type ObjectStorage } from "./storage";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Alerts: email (Resend), a generic webhook (WhatsApp/SMS bridge) and Slack, all optional.
// ---------------------------------------------------------------------------

export interface AlertPayload {
  kind: "takedown.new" | "takedown.escalation";
  id: string;
  reason: string;
  sla_due_at: string;
  minutes_left: number;
  asset_ref: string | null;
  admin_url: string;
}

export type Alerter = (p: AlertPayload) => Promise<number>;

/** Sends to every configured channel; returns how many accepted it. Never throws. */
export const defaultAlerter: Alerter = async (p) => {
  const e = env();
  const text = `${p.kind === "takedown.new" ? "New takedown request" : "Takedown SLA at risk"}: ${TAKEDOWN_REASON_LABELS[p.reason as keyof typeof TAKEDOWN_REASON_LABELS] ?? p.reason}. Due ${p.sla_due_at} (${p.minutes_left} min left). ${p.admin_url}`;
  const sends: Promise<boolean>[] = [];
  const post = async (url: string, body: unknown, headers: Record<string, string> = {}) => {
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
      return r.ok;
    } catch (err) {
      logger.warn({ err }, "takedown alert failed");
      return false;
    }
  };
  if (e.TAKEDOWN_ALERT_WEBHOOK) sends.push(post(e.TAKEDOWN_ALERT_WEBHOOK, { ...p, text }));
  if (e.SLACK_WEBHOOK_URL) sends.push(post(e.SLACK_WEBHOOK_URL, { text }));
  if (e.TAKEDOWN_ALERT_EMAIL && e.RESEND_API_KEY)
    sends.push(post("https://api.resend.com/emails", { from: process.env.INVITE_FROM_EMAIL ?? "Kissa Studio <alerts@kissa.studio>", to: [e.TAKEDOWN_ALERT_EMAIL], subject: text.slice(0, 120), text }, { Authorization: `Bearer ${e.RESEND_API_KEY}` }));
  if (!sends.length) logger.error({ takedown: p.id }, "takedown received but no alert channel is configured");
  return (await Promise.all(sends)).filter(Boolean).length;
};

function adminUrl(id: string) {
  let base = process.env.APP_URL ?? "";
  try {
    base = env().APP_URL;
  } catch {
    // an alert must never fail because unrelated env is missing
  }
  return `${base.replace(/\/$/, "")}/admin/takedowns#${id}`;
}

// ---------------------------------------------------------------------------
// Public report
// ---------------------------------------------------------------------------

const recent = new Map<string, number[]>();
/** 5 reports per IP per hour (in-memory; good enough for one web instance). */
export function rateLimitReport(ip: string, now = Date.now()) {
  const hits = (recent.get(ip) ?? []).filter((t) => now - t < 3_600_000);
  if (hits.length >= 5) throw new AppError("RATE_LIMITED", "Too many reports from this address. Email us instead.");
  recent.set(ip, [...hits, now]);
}

export async function submitTakedown(raw: unknown, meta: { ip?: string; now?: Date } = {}, deps: { database?: DB; alert?: Alerter } = {}) {
  const input = takedownInput.parse(raw);
  if (input.website) throw new AppError("BAD_REQUEST", "Rejected");
  const database = deps.database ?? defaultDb();
  const now = meta.now ?? new Date();
  const assetId = assetIdFromRef(input.asset_ref);
  const [asset] = assetId ? await database.select({ id: mediaAssets.id, workspace_id: mediaAssets.workspace_id }).from(mediaAssets).where(eq(mediaAssets.id, assetId)) : [];
  const [row] = await database
    .insert(takedownRequests)
    .values({
      workspace_id: asset?.workspace_id ?? null,
      asset_id: asset?.id ?? null,
      asset_ref: input.asset_ref || null,
      description: input.description || null,
      reason: input.reason,
      complainant_name: input.name.normalize("NFC"),
      complainant_email: input.email.toLowerCase(),
      evidence_url: input.evidence_url ?? null,
      declaration: { text: TAKEDOWN_DECLARATION, at: now.toISOString(), ip: meta.ip ?? null },
      received_at: now,
      sla_due_at: slaDueAt(now),
      source: "web",
    })
    .returning();
  await audit({ workspaceId: row.workspace_id, actorId: null, action: "takedown.received", target: { type: "takedown_request", id: row.id }, payload: { reason: row.reason, source: "web" } }, database);
  const sent = await (deps.alert ?? defaultAlerter)({ kind: "takedown.new", id: row.id, reason: row.reason, sla_due_at: row.sla_due_at.toISOString(), minutes_left: slaState(row.sla_due_at, now).minutes_left, asset_ref: row.asset_ref, admin_url: adminUrl(row.id) });
  if (sent > 0) await database.update(takedownRequests).set({ alerted_at: new Date() }).where(eq(takedownRequests.id, row.id));
  return { id: row.id, sla_due_at: row.sla_due_at };
}

/** Admin: a complaint that arrived by email to the alias. */
export async function recordEmailedTakedown(adminId: string, raw: unknown, deps: { database?: DB; alert?: Alerter } = {}) {
  const r = await submitTakedown({ ...(raw as object), declaration: true }, {}, deps);
  const database = deps.database ?? defaultDb();
  await database.update(takedownRequests).set({ source: "email", notes: `Entered by admin ${adminId}` }).where(eq(takedownRequests.id, r.id));
  return r;
}

// ---------------------------------------------------------------------------
// Admin actions (platform staff)
// ---------------------------------------------------------------------------

export async function listTakedowns(database: DB = defaultDb(), now = new Date()) {
  const rows = await database
    .select({ t: takedownRequests, asset: { id: mediaAssets.id, mime: mediaAssets.mime, disabled_at: mediaAssets.disabled_at, language: mediaAssets.language } })
    .from(takedownRequests)
    .leftJoin(mediaAssets, eq(mediaAssets.id, takedownRequests.asset_id))
    .orderBy(sql`case when ${takedownRequests.status} = 'open' then 0 else 1 end`, asc(takedownRequests.sla_due_at))
    .limit(500);
  return rows.map((r) => ({ ...r.t, asset: r.asset?.id ? r.asset : null, sla: slaState(r.t.sla_due_at, now) }));
}

async function loadTakedown(database: DB, id: string) {
  if (!UUID.test(id)) throw new AppError("NOT_FOUND", "Takedown request not found");
  const [t] = await database.select().from(takedownRequests).where(eq(takedownRequests.id, id));
  if (!t) throw new AppError("NOT_FOUND", "Takedown request not found");
  return t;
}

/**
 * Disable a media asset: downloads return 410, and the object moves to a fresh random key so
 * every signed URL already handed out stops working.
 */
export async function disableAsset(database: DB, store: ObjectStorage, assetId: string, actorId: string | null, reason: string) {
  const [a] = await database.select().from(mediaAssets).where(eq(mediaAssets.id, assetId));
  if (!a) throw new AppError("NOT_FOUND", "Asset not found");
  if (a.disabled_at) return a;
  const newKey = `ws/${a.workspace_id}/disabled/${randomUUID()}/${a.storage_key.split("/").pop() ?? "file"}`;
  try {
    await store.put(newKey, await store.get(a.storage_key), a.mime);
    await store.delete(a.storage_key);
  } catch (err) {
    logger.warn({ err, assetId }, "object rotation failed; asset is still blocked in the app");
  }
  const [row] = await database.update(mediaAssets).set({ disabled_at: new Date(), storage_key: newKey }).where(eq(mediaAssets.id, assetId)).returning();
  await audit({ workspaceId: a.workspace_id, actorId, action: "asset.disabled", target: { type: "media_asset", id: a.id }, payload: { reason } }, database);
  return row;
}

export async function actionTakedown(adminId: string, id: string, raw: { action: "disable" | "reject" | "note"; reason?: string; note?: string; asset_id?: string }, deps: { database?: DB; storage?: ObjectStorage } = {}) {
  const database = deps.database ?? defaultDb();
  const t = await loadTakedown(database, id);
  const note = raw.note?.trim() ? `${t.notes ? `${t.notes}\n` : ""}[${new Date().toISOString()}] ${raw.note.trim().slice(0, 2000)}` : t.notes;
  if (raw.action === "note") {
    await database.update(takedownRequests).set({ notes: note }).where(eq(takedownRequests.id, id));
    return { ok: true };
  }
  if (raw.action === "reject") {
    if (!raw.reason?.trim()) throw new AppError("BAD_REQUEST", "Give a reason for rejecting");
    await database.update(takedownRequests).set({ status: "rejected", decision_reason: raw.reason.trim().slice(0, 2000), actioned_at: new Date(), actioned_by: adminId, notes: note }).where(eq(takedownRequests.id, id));
    await audit({ workspaceId: t.workspace_id, actorId: adminId, action: "takedown.rejected", target: { type: "takedown_request", id }, payload: { reason: raw.reason } }, database);
    return { ok: true };
  }
  const assetId = raw.asset_id ?? t.asset_id;
  if (!assetId || !UUID.test(assetId)) throw new AppError("BAD_REQUEST", "Link the request to an asset first");
  const asset = await disableAsset(database, deps.storage ?? defaultStorage(), assetId, adminId, `takedown ${id}`);
  await database
    .update(takedownRequests)
    .set({ status: "actioned", asset_id: asset.id, workspace_id: asset.workspace_id, actioned_at: new Date(), actioned_by: adminId, notes: note })
    .where(eq(takedownRequests.id, id));
  await audit({ workspaceId: asset.workspace_id, actorId: adminId, action: "takedown.actioned", target: { type: "takedown_request", id }, payload: { asset_id: asset.id } }, database);
  return { ok: true, asset_id: asset.id };
}

/** Cron every 15 min: re-alert open requests within 30 min of (or past) their SLA, at most every 15 min each. */
export async function escalateTakedowns(deps: { database?: DB; alert?: Alerter; now?: Date } = {}) {
  const database = deps.database ?? defaultDb();
  const now = deps.now ?? new Date();
  const due = await database
    .select()
    .from(takedownRequests)
    .where(
      and(
        eq(takedownRequests.status, "open"),
        lte(takedownRequests.sla_due_at, new Date(now.getTime() + ESCALATE_WITHIN_MS)),
        or(isNull(takedownRequests.escalated_at), lte(takedownRequests.escalated_at, new Date(now.getTime() - 14 * 60_000))),
      ),
    );
  for (const t of due) {
    await (deps.alert ?? defaultAlerter)({ kind: "takedown.escalation", id: t.id, reason: t.reason, sla_due_at: t.sla_due_at.toISOString(), minutes_left: slaState(t.sla_due_at, now).minutes_left, asset_ref: t.asset_ref, admin_url: adminUrl(t.id) });
    await database.update(takedownRequests).set({ escalated_at: now }).where(eq(takedownRequests.id, t.id));
  }
  return { escalated: due.length };
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

/** A signed URL for an asset in the workspace; 410 once it was disabled (takedown). */
export async function assetDownloadUrl(workspaceId: string, assetId: string, deps: { database?: DB; storage?: ObjectStorage } = {}) {
  if (!UUID.test(assetId)) throw new AppError("NOT_FOUND", "File not found");
  const database = deps.database ?? defaultDb();
  const [a] = await database.select().from(mediaAssets).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.workspace_id, workspaceId)));
  if (!a) throw new AppError("NOT_FOUND", "File not found");
  if (a.disabled_at) throw new AppError("GONE", "This file was disabled after a takedown request");
  const filename = (a.metadata as { filename?: string }).filename;
  return (deps.storage ?? defaultStorage()).presignGet(a.storage_key, 600, filename);
}

// ---------------------------------------------------------------------------
// Audit viewer
// ---------------------------------------------------------------------------

export interface AuditFilter {
  action?: string;
  actor?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export async function listAudit(actor: Actor, f: AuditFilter, database: DB = defaultDb()) {
  if (!can({ role: actor.role }, "view_audit")) throw new AppError("FORBIDDEN", "Only owners and admins can see the audit log");
  const conds = [eq(auditLog.workspace_id, actor.workspaceId)];
  if (f.action) conds.push(ilike(auditLog.action, `${f.action.replace(/[%_\\]/g, "")}%`));
  if (f.actor && UUID.test(f.actor)) conds.push(eq(auditLog.actor_id, f.actor));
  if (f.from && !Number.isNaN(Date.parse(f.from))) conds.push(gte(auditLog.created_at, new Date(f.from)));
  if (f.to && !Number.isNaN(Date.parse(f.to))) conds.push(lte(auditLog.created_at, new Date(new Date(f.to).getTime() + 86_399_999)));
  return database
    .select()
    .from(auditLog)
    .where(and(...conds))
    .orderBy(desc(auditLog.created_at))
    .limit(Math.min(f.limit ?? 200, 10_000));
}

export async function auditActors(workspaceId: string, database: DB = defaultDb()) {
  return database.select({ user_id: members.user_id, role: members.role }).from(members).where(eq(members.workspace_id, workspaceId));
}

const csvCell = (v: unknown) => {
  const s = v == null ? "" : typeof v === "string" ? v : JSON.stringify(v);
  // neutralise spreadsheet formulas
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function auditCsv(rows: (typeof auditLog.$inferSelect)[]): string {
  const head = ["created_at", "actor_id", "action", "target_type", "target_id", "payload"];
  return "\uFEFF" + [head.join(","), ...rows.map((r) => [r.created_at.toISOString(), r.actor_id, r.action, r.target_type, r.target_id, r.payload].map(csvCell).join(","))].join("\r\n");
}

// ---------------------------------------------------------------------------
// Delivery package
// ---------------------------------------------------------------------------

export async function startDeliveryPackage(actor: Actor, locId: string, raw: unknown, deps: { database?: DB; enqueueFn?: typeof enqueue } = {}) {
  if (!can({ role: actor.role }, "localize")) throw new AppError("FORBIDDEN", "You can't export delivery packages");
  if ((raw as { declaration?: unknown } | null)?.declaration !== true) throw new AppError("DECLARATION_REQUIRED", "Confirm the AI-generated content declaration to export");
  if (!UUID.test(locId)) throw new AppError("NOT_FOUND", "Localization not found");
  const database = deps.database ?? defaultDb();
  const [loc] = await database
    .select({ id: localizations.id })
    .from(localizations)
    .innerJoin(seriesTable, eq(seriesTable.id, localizations.series_id))
    .where(and(eq(localizations.id, locId), eq(seriesTable.workspace_id, actor.workspaceId)));
  if (!loc) throw new AppError("NOT_FOUND", "Localization not found");
  const jobId = await (deps.enqueueFn ?? enqueue)("loc.package", { workspaceId: actor.workspaceId, userId: actor.userId, localizationId: loc.id, declaration: makeDeclaration(actor.userId) }, { retryLimit: 1 });
  return { job_id: jobId };
}
