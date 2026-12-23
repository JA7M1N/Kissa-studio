import "server-only";
import { sql } from "drizzle-orm";
import { rateLimits } from "@/db/schema";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";

const HOUR = 3_600_000;

/** Count one hit on `key` in the current fixed window; returns the new count. */
export async function hit(key: string, windowMs = HOUR, database: DB = defaultDb(), now = new Date()): Promise<number> {
  const start = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const [r] = await database
    .insert(rateLimits)
    .values({ key, window_start: start, count: 1 })
    .onConflictDoUpdate({ target: [rateLimits.key, rateLimits.window_start], set: { count: sql`${rateLimits.count} + 1` } })
    .returning({ count: rateLimits.count });
  return r.count;
}

export function aiLimits() {
  return {
    perUser: Number(process.env.AI_RATE_LIMIT_USER_PER_HOUR ?? 120),
    perWorkspace: Number(process.env.AI_RATE_LIMIT_WORKSPACE_PER_HOUR ?? 600),
  };
}

/**
 * Every AI request (job or synchronous call) counts against the user and the workspace.
 * Hourly fixed windows; budgets in llm_calls still cap spend separately.
 */
export async function assertAiRateLimit(ctx: { userId?: string | null; workspaceId?: string | null }, database: DB = defaultDb(), now = new Date()) {
  const { perUser, perWorkspace } = aiLimits();
  if (ctx.userId && (await hit(`ai:user:${ctx.userId}`, HOUR, database, now)) > perUser)
    throw new AppError("RATE_LIMITED", `You've made ${perUser} AI requests this hour. Try again in a little while.`);
  if (ctx.workspaceId && (await hit(`ai:ws:${ctx.workspaceId}`, HOUR, database, now)) > perWorkspace)
    throw new AppError("RATE_LIMITED", `This workspace has made ${perWorkspace} AI requests this hour. Try again in a little while.`);
}

/** Drop windows older than a day (called by the daily purge). */
export async function pruneRateLimits(database: DB = defaultDb(), now = new Date()) {
  await database.delete(rateLimits).where(sql`${rateLimits.window_start} < ${new Date(now.getTime() - 24 * HOUR).toISOString()}::timestamptz`);
}
