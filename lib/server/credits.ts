import "server-only";
import { and, asc, eq, gt, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { creditLedger, creditReservations, workspaces } from "@/db/schema";
import { creditCost, formatMinutes, type CreditTier } from "@/lib/billing/plans";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";

/**
 * Localization credits (Prompt 17). Units are credit-ms: one credit-minute is one dub_ai
 * minute, other tiers are weighted by price. Grants are lots (`remaining_ms`); usage consumes
 * the soonest-expiring lots first so included minutes are used before bought ones.
 * available = ledger balance - active reservations.
 */

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

export interface CreditCharge {
  workspaceId: string;
  /** Finished duration of the job in ms (per target language). */
  ms: number;
  reason: "dub" | "lipsync";
  ref: string;
  tier?: CreditTier;
}

const tierFor = (c: CreditCharge): CreditTier =>
  c.tier ?? (c.reason === "lipsync" ? "lipsync" : "dub_ai");

export async function balance(workspaceId: string, database: DB | Tx = defaultDb()) {
  const [w] = await database
    .select({ ledger: workspaces.credit_balance_ms })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  const [h] = await database
    .select({ held: sql<number>`coalesce(sum(${creditReservations.ms}), 0)`.mapWith(Number) })
    .from(creditReservations)
    .where(
      and(
        eq(creditReservations.workspace_id, workspaceId),
        eq(creditReservations.status, "active"),
      ),
    );
  const ledger = w?.ledger ?? 0;
  return { ledger_ms: ledger, held_ms: h.held, available_ms: ledger - h.held };
}

function insufficient(needed: number, available: number) {
  return new AppError(
    "INSUFFICIENT_CREDITS",
    `Not enough localization credits: this needs ${formatMinutes(needed)}, you have ${formatMinutes(Math.max(0, available))}. Buy credits in Settings → Billing.`,
  );
}

/** Pre-flight for the UI: refuse early with the buy-credits message. */
export async function ensureAvailable(
  workspaceId: string,
  creditMs: number,
  database: DB = defaultDb(),
) {
  const b = await balance(workspaceId, database);
  if (b.available_ms < creditMs) throw insufficient(creditMs, b.available_ms);
  return b;
}

/** Hold credits for a job; idempotent on `ref` (returns the existing hold). */
export async function reserve(
  charge: CreditCharge,
  database: DB = defaultDb(),
): Promise<{ ok: true; reservation: string; credit_ms: number }> {
  const need = creditCost(charge.ms, tierFor(charge));
  return database.transaction(async (tx) => {
    await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, charge.workspaceId))
      .for("update");
    const [existing] = await tx
      .select()
      .from(creditReservations)
      .where(eq(creditReservations.ref, charge.ref));
    if (existing) return { ok: true as const, reservation: existing.id, credit_ms: existing.ms };
    const b = await balance(charge.workspaceId, tx);
    if (b.available_ms < need) throw insufficient(need, b.available_ms);
    const [row] = await tx
      .insert(creditReservations)
      .values({
        workspace_id: charge.workspaceId,
        ref: charge.ref,
        tier: tierFor(charge),
        ms: need,
      })
      .returning();
    return { ok: true as const, reservation: row.id, credit_ms: need };
  });
}

async function writeLedger(
  tx: Tx,
  workspaceId: string,
  delta: number,
  fields: Omit<typeof creditLedger.$inferInsert, "workspace_id" | "delta_ms" | "balance_after_ms">,
) {
  const [w] = await tx
    .select({ bal: workspaces.credit_balance_ms })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for("update");
  if (!w) throw new AppError("NOT_FOUND", "Workspace not found");
  const after = w.bal + delta;
  await tx
    .update(workspaces)
    .set({ credit_balance_ms: after })
    .where(eq(workspaces.id, workspaceId));
  const [row] = await tx
    .insert(creditLedger)
    .values({ workspace_id: workspaceId, delta_ms: delta, balance_after_ms: after, ...fields })
    .returning();
  return row;
}

/** Take `ms` from lots, soonest-expiring first (never-expiring last). */
async function consumeLots(tx: Tx, workspaceId: string, ms: number) {
  let left = ms;
  const lots = await tx
    .select({ id: creditLedger.id, remaining: creditLedger.remaining_ms })
    .from(creditLedger)
    .where(and(eq(creditLedger.workspace_id, workspaceId), gt(creditLedger.remaining_ms, 0)))
    .orderBy(sql`${creditLedger.expires_at} asc nulls last`, asc(creditLedger.created_at))
    .for("update");
  for (const lot of lots) {
    if (left <= 0) break;
    const take = Math.min(left, lot.remaining ?? 0);
    await tx
      .update(creditLedger)
      .set({ remaining_ms: (lot.remaining ?? 0) - take })
      .where(eq(creditLedger.id, lot.id));
    left -= take;
  }
}

/** Charge the finished duration (rounded up to 6 s, weighted by tier) and close the hold. Idempotent. */
export async function commit(
  reservation: string,
  actualMs: number,
  database: DB = defaultDb(),
): Promise<{ ok: true; charged_ms: number }> {
  return database.transaction(async (tx) => {
    const [r] = await tx
      .select()
      .from(creditReservations)
      .where(eq(creditReservations.id, reservation))
      .for("update");
    if (!r) throw new AppError("NOT_FOUND", "Credit reservation not found");
    if (r.status !== "active") return { ok: true as const, charged_ms: r.committed_ms ?? 0 };
    const charge = creditCost(actualMs, r.tier as CreditTier);
    await tx
      .update(creditReservations)
      .set({ status: "committed", committed_ms: charge })
      .where(eq(creditReservations.id, r.id));
    if (charge > 0) {
      await consumeLots(tx, r.workspace_id, charge);
      await writeLedger(tx, r.workspace_id, -charge, {
        reason: "usage",
        ref: r.ref,
        tier: r.tier,
        ref_type: "reservation",
        ref_id: r.id,
      });
    }
    return { ok: true as const, charged_ms: charge };
  });
}

export async function release(
  reservation: string,
  database: DB = defaultDb(),
): Promise<{ ok: true }> {
  await database
    .update(creditReservations)
    .set({ status: "released" })
    .where(and(eq(creditReservations.id, reservation), eq(creditReservations.status, "active")));
  return { ok: true };
}

/** Add credits. Purchases and plan grants are idempotent on (workspace, reason, ref). */
export async function grant(
  input: {
    workspaceId: string;
    ms: number;
    reason: "purchase" | "plan_grant" | "refund" | "adjustment";
    ref: string;
    expiresAt?: Date | null;
    note?: string;
  },
  database: DB = defaultDb(),
): Promise<boolean> {
  return database.transaction(async (tx) => {
    if (input.reason === "purchase" || input.reason === "plan_grant") {
      const [dup] = await tx
        .select({ id: creditLedger.id })
        .from(creditLedger)
        .where(
          and(
            eq(creditLedger.workspace_id, input.workspaceId),
            eq(creditLedger.reason, input.reason),
            eq(creditLedger.ref, input.ref),
          ),
        );
      if (dup) return false;
    }
    await writeLedger(tx, input.workspaceId, input.ms, {
      reason: input.reason,
      ref: input.ref,
      expires_at: input.expiresAt ?? null,
      remaining_ms: input.ms > 0 ? input.ms : null,
      note: input.note ?? null,
    });
    return true;
  });
}

/** Scheduled: included minutes don't roll over. Writes a negative adjustment for what is left of each expired lot. */
export async function expireGrants(now = new Date(), database: DB = defaultDb()) {
  const lots = await database
    .select()
    .from(creditLedger)
    .where(
      and(
        isNotNull(creditLedger.expires_at),
        lte(creditLedger.expires_at, now),
        gt(creditLedger.remaining_ms, 0),
      ),
    );
  for (const lot of lots) {
    await database.transaction(async (tx) => {
      const [fresh] = await tx
        .select()
        .from(creditLedger)
        .where(eq(creditLedger.id, lot.id))
        .for("update");
      const left = fresh?.remaining_ms ?? 0;
      if (left <= 0) return;
      await tx.update(creditLedger).set({ remaining_ms: 0 }).where(eq(creditLedger.id, lot.id));
      await writeLedger(tx, lot.workspace_id, -left, {
        reason: "adjustment",
        ref: `expire:${lot.id}`,
        note: "Included minutes expired at period end",
      });
    });
  }
  return { expired: lots.length };
}

export async function ledgerFor(workspaceId: string, database: DB = defaultDb(), limit = 100) {
  return database
    .select()
    .from(creditLedger)
    .where(eq(creditLedger.workspace_id, workspaceId))
    .orderBy(sql`${creditLedger.created_at} desc`)
    .limit(limit);
}

/** Daily usage (credit-ms) for the last `days` days, for the billing chart. */
export async function usageByDay(workspaceId: string, days = 30, database: DB = defaultDb()) {
  return database
    .select({
      day: sql<string>`to_char(date_trunc('day', ${creditLedger.created_at} at time zone 'Asia/Kolkata'), 'YYYY-MM-DD')`,
      ms: sql<number>`-sum(${creditLedger.delta_ms})`.mapWith(Number),
    })
    .from(creditLedger)
    .where(
      and(
        eq(creditLedger.workspace_id, workspaceId),
        inArray(creditLedger.reason, ["usage"]),
        sql`${creditLedger.created_at} > now() - make_interval(days => ${days})`,
      ),
    )
    .groupBy(sql`1`)
    .orderBy(sql`1`);
}
