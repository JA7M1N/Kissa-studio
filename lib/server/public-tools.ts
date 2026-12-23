import "server-only";
import { track } from "./analytics";
import { createHash } from "node:crypto";
import { and, desc, eq, gt, isNull, lt, or, sql, count } from "drizzle-orm";
import { z } from "zod";
import { leads, publicUsage, workspaces } from "@/db/schema";
import { HOOKCHECK_DAILY_LIMIT, hookCheckInput, overallScore } from "@/lib/hookcheck";
import type { HookCheck } from "@/lib/schemas/eval";
import { SERIES_LANGUAGES } from "@/lib/series-options";
import { nfc } from "@/lib/text";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";
import { hookCheckPublic } from "./eval";
import type { Gateway } from "./llm";
import { logger } from "./logger";

const DAY_MS = 24 * 3_600_000;
const SYSTEM_SLUG = "kissa-public-tools";

export function hashIp(ip: string) {
  return createHash("sha256").update(`${process.env.PUBLIC_HASH_SALT ?? "kissa-public"}:${ip}`).digest("hex");
}

/** Cloudflare Turnstile server check. Skipped when no secret is configured (local dev, tests). */
export async function verifyTurnstile(token: string | undefined, ip: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  if (!token) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (ip && ip !== "unknown") body.set("remoteip", ip);
  try {
    const res = await fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
    const out = (await res.json()) as { success?: boolean };
    return out.success === true;
  } catch (e) {
    logger.warn({ err: e }, "turnstile verify failed");
    return false;
  }
}

/** Uses in the last 24 h for this IP or this device cookie, whichever is higher. */
export async function usageToday(database: DB, tool: string, ipHash: string, deviceId: string, now = new Date()) {
  const since = new Date(now.getTime() - DAY_MS);
  const [r] = await database
    .select({
      ip: sql<number>`count(*) filter (where ${publicUsage.ip_hash} = ${ipHash})`.mapWith(Number),
      device: sql<number>`count(*) filter (where ${publicUsage.device_id} = ${deviceId})`.mapWith(Number),
    })
    .from(publicUsage)
    .where(and(eq(publicUsage.tool, tool), gt(publicUsage.created_at, since), or(eq(publicUsage.ip_hash, ipHash), eq(publicUsage.device_id, deviceId))));
  return Math.max(r.ip, r.device);
}

/** The internal workspace that owns public tool LLM usage (and its monthly budget cap). */
export async function systemWorkspaceId(database: DB): Promise<string> {
  const [hit] = await database.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.slug, SYSTEM_SLUG));
  if (hit) return hit.id;
  const [row] = await database
    .insert(workspaces)
    .values({ name: "Kissa public tools", slug: SYSTEM_SLUG, settings: { system: true, monthly_llm_budget_paise: 2_000_00 } })
    .onConflictDoNothing()
    .returning({ id: workspaces.id });
  if (row) return row.id;
  const [again] = await database.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.slug, SYSTEM_SLUG));
  return again.id;
}

export interface HookCheckOutcome extends HookCheck {
  id: string;
  remaining: number;
}

export async function runHookCheck(
  raw: unknown,
  meta: { ip: string; deviceId: string; now?: Date },
  deps: { gateway: Pick<Gateway, "generateStructured">; database?: DB; fetchImpl?: typeof fetch },
): Promise<HookCheckOutcome> {
  const database = deps.database ?? defaultDb();
  const input = hookCheckInput.parse(raw);
  const now = meta.now ?? new Date();
  const ipHash = hashIp(meta.ip);
  const used = await usageToday(database, "hookcheck", ipHash, meta.deviceId, now);
  if (used >= HOOKCHECK_DAILY_LIMIT)
    throw new AppError("RATE_LIMITED", `That's ${HOOKCHECK_DAILY_LIMIT} checks today. Sign up free to score every episode of your series.`);
  if (!(await verifyTurnstile(input.turnstile_token, meta.ip, deps.fetchImpl))) throw new AppError("BAD_REQUEST", "Please complete the captcha and try again");
  const workspaceId = await systemWorkspaceId(database);
  const out = await hookCheckPublic(input, { gateway: deps.gateway, workspaceId });
  const [row] = await database
    .insert(publicUsage)
    .values({
      tool: "hookcheck",
      ip_hash: ipHash,
      device_id: meta.deviceId,
      created_at: now,
      language: input.language,
      episode_number: input.episode_number,
      paywall_episode: input.paywall_episode,
      hook_score: out.hook.score,
      cliffhanger_score: out.cliffhanger.score,
      script_text: input.text,
      result: out,
    })
    .returning({ id: publicUsage.id });
  track("hookcheck_used", { distinctId: `device:${meta.deviceId}`, props: { language: input.language, episode_number: input.episode_number, hook_score: out.hook.score, cliffhanger_score: out.cliffhanger.score } });
  return { ...out, id: row.id, remaining: Math.max(0, HOOKCHECK_DAILY_LIMIT - used - 1) };
}

export interface PublicHookResult {
  id: string;
  language: string | null;
  episode_number: number | null;
  hook: number;
  cliffhanger: number;
  overall: number;
  /** Reasons and fixes, until the 24-hour purge. */
  detail: HookCheck | null;
}

export async function getHookResult(id: string, database: DB = defaultDb()): Promise<PublicHookResult | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const [r] = await database.select().from(publicUsage).where(and(eq(publicUsage.id, id), eq(publicUsage.tool, "hookcheck")));
  if (!r || r.hook_score == null || r.cliffhanger_score == null) return null;
  return {
    id: r.id,
    language: r.language,
    episode_number: r.episode_number,
    hook: r.hook_score,
    cliffhanger: r.cliffhanger_score,
    overall: overallScore(r.hook_score, r.cliffhanger_score),
    detail: r.purged_at ? null : ((r.result as HookCheck | null) ?? null),
  };
}

/** Job 'public.purge': drop script text and anything quoting it after 24 h. Scores and language stay. */
export async function purgePublicText(database: DB = defaultDb(), now = new Date()) {
  const cutoff = new Date(now.getTime() - DAY_MS);
  const rows = await database
    .update(publicUsage)
    .set({ script_text: null, result: null, purged_at: now })
    .where(and(isNull(publicUsage.purged_at), lt(publicUsage.created_at, cutoff)))
    .returning({ id: publicUsage.id });
  return rows.length;
}

// ---------------------------------------------------------------------------
// Demo requests
// ---------------------------------------------------------------------------

const list = (max: number) => z.array(z.string().trim().min(1).max(60)).max(max).default([]);
export const leadInput = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.email().max(200),
  phone: z.string().trim().max(30).optional(),
  studio: z.string().trim().min(1).max(160),
  role: z.string().trim().min(1).max(80),
  platforms: list(12),
  monthly_series: z.enum(["1", "2-5", "6-15", "16+"]),
  languages: z.array(z.enum([...SERIES_LANGUAGES, "ml", "gu", "pa", "od"])).max(12).default([]),
  locale: z.enum(["en", "hi"]).default("en"),
  /** Honeypot: real people leave it empty. */
  website: z.string().max(0).optional(),
});

export async function createLead(raw: unknown, meta: { ip: string; now?: Date }, deps: { database?: DB; fetchImpl?: typeof fetch } = {}) {
  const database = deps.database ?? defaultDb();
  const input = leadInput.parse(raw);
  const now = meta.now ?? new Date();
  const ipHash = hashIp(meta.ip);
  const [{ n }] = await database
    .select({ n: count() })
    .from(leads)
    .where(and(eq(leads.ip_hash, ipHash), gt(leads.created_at, new Date(now.getTime() - DAY_MS))));
  if (n >= 3) throw new AppError("RATE_LIMITED", "We already have your request. We'll be in touch soon.");
  const [row] = await database
    .insert(leads)
    .values({
      name: nfc(input.name),
      email: input.email.toLowerCase(),
      phone: input.phone || null,
      studio: nfc(input.studio),
      role: nfc(input.role),
      platforms: input.platforms.map(nfc),
      monthly_series: input.monthly_series,
      languages: input.languages,
      locale: input.locale,
      ip_hash: ipHash,
      created_at: now,
    })
    .returning();
  const sent = await notifyFounder(row, deps.fetchImpl ?? fetch);
  if (sent) await database.update(leads).set({ notified_at: new Date() }).where(eq(leads.id, row.id));
  return { id: row.id, notified: sent };
}

async function notifyFounder(l: typeof leads.$inferSelect, fetchImpl: typeof fetch) {
  const to = process.env.FOUNDER_EMAIL;
  const key = process.env.RESEND_API_KEY;
  if (!to || !key) return false;
  const text = [
    `New demo request`,
    ``,
    `Name: ${l.name}`,
    `Email: ${l.email}`,
    `Phone: ${l.phone ?? "-"}`,
    `Studio: ${l.studio}`,
    `Role: ${l.role}`,
    `Platforms: ${l.platforms.join(", ") || "-"}`,
    `Series per month: ${l.monthly_series}`,
    `Languages: ${l.languages.join(", ") || "-"}`,
  ].join("\n");
  try {
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.INVITE_FROM_EMAIL ?? "Kissa Studio <hello@kissa.studio>",
        to: [to],
        reply_to: l.email,
        subject: `Demo request: ${l.studio} (${l.monthly_series} series/month)`,
        text,
      }),
    });
    return res.ok;
  } catch (e) {
    logger.warn({ err: e }, "lead email failed");
    return false;
  }
}

/** Recent leads for the founder (internal admin). */
export async function listLeads(database: DB = defaultDb(), limit = 200) {
  return database.select().from(leads).orderBy(desc(leads.created_at)).limit(limit);
}
