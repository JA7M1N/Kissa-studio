import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import { llmCalls, workspaces } from "@/db/schema";
import { db as defaultDb, type DB } from "../db";
import type { UsageStore } from "./gateway";

/** Start of the current calendar month in IST (Asia/Kolkata, UTC+5:30), as a UTC Date. */
export function monthStartIst(now: Date): Date {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const startIst = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1);
  return new Date(startIst - 330 * 60_000);
}

export function dbUsageStore(database: DB = defaultDb()): UsageStore {
  return {
    async settings(workspaceId) {
      const [ws] = await database
        .select({ settings: workspaces.settings })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .limit(1);
      return ws?.settings ?? {};
    },
    async monthToDateCostPaise(workspaceId, now) {
      const [row] = await database
        .select({ total: sql<string>`coalesce(sum(${llmCalls.cost_paise}), 0)` })
        .from(llmCalls)
        .where(and(eq(llmCalls.workspace_id, workspaceId), gte(llmCalls.created_at, monthStartIst(now))));
      return Number(row?.total ?? 0);
    },
    async log(row) {
      await database.insert(llmCalls).values(row);
    },
  };
}
