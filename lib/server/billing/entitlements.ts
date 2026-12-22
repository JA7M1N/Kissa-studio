import "server-only";
import { and, count, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { invites, members, series, subscriptions, workspaces } from "@/db/schema";
import {
  getEntitlements,
  languageAllowed,
  PLANS,
  type Entitlements,
  type FeatureKey,
} from "@/lib/billing/plans";
import { db as defaultDb, type DB } from "../db";
import { AppError } from "../errors";

const FEATURE_LABEL: Record<FeatureKey, string> = {
  style_memory: "Style memory",
  review_links: "Client review links",
  localization: "Localization",
  lipsync: "Lip-sync",
};

export async function entitlementsFor(
  workspaceId: string,
  database: DB = defaultDb(),
  now = new Date(),
): Promise<Entitlements> {
  const [ws] = await database
    .select({ plan: workspaces.plan, trial_ends_at: workspaces.trial_ends_at })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!ws) throw new AppError("NOT_FOUND", "Workspace not found");
  const [sub] = await database
    .select({ seats: subscriptions.seats })
    .from(subscriptions)
    .where(and(eq(subscriptions.workspace_id, workspaceId), eq(subscriptions.status, "active")))
    .orderBy(desc(subscriptions.created_at))
    .limit(1);
  return getEntitlements(ws, sub?.seats ?? null, now);
}

const upgrade = (what: string) =>
  new AppError("PLAN_LIMIT", `${what} Upgrade your plan in Settings → Billing.`);

export async function assertFeature(
  workspaceId: string,
  feature: FeatureKey,
  database: DB = defaultDb(),
) {
  const e = await entitlementsFor(workspaceId, database);
  if (!e.features[feature]) throw upgrade(`${FEATURE_LABEL[feature]} isn't included in your plan.`);
  return e;
}

export async function assertLanguage(
  workspaceId: string,
  language: string,
  database: DB = defaultDb(),
) {
  const e = await entitlementsFor(workspaceId, database);
  if (!languageAllowed(e, language))
    throw upgrade(`Your plan covers ${(e.languages as string[]).join(", ") || "no languages"}.`);
  return e;
}

export async function assertSeriesSlot(workspaceId: string, database: DB = defaultDb()) {
  const e = await entitlementsFor(workspaceId, database);
  if (e.maxActiveSeries === null) return e;
  const [{ n }] = await database
    .select({ n: count() })
    .from(series)
    .where(
      and(
        eq(series.workspace_id, workspaceId),
        isNull(series.deleted_at),
        ne(series.status, "delivered"),
        sql`${series.id}::text <> coalesce((select settings->'onboarding'->>'sample_series_id' from workspaces where id = ${workspaceId}), '')`,
      ),
    );
  if (n >= e.maxActiveSeries)
    throw upgrade(
      e.maxActiveSeries === 0
        ? "Your plan doesn't include series."
        : `Your plan allows ${e.maxActiveSeries} active series.`,
    );
  return e;
}

/** Members plus pending invites must stay within the seat count. */
export async function assertSeatAvailable(
  workspaceId: string,
  database: DB = defaultDb(),
  now = new Date(),
) {
  const e = await entitlementsFor(workspaceId, database, now);
  if (e.maxSeats === null) return e;
  const [{ m }] = await database
    .select({ m: count() })
    .from(members)
    .where(eq(members.workspace_id, workspaceId));
  const [{ i }] = await database
    .select({ i: count() })
    .from(invites)
    .where(
      and(
        eq(invites.workspace_id, workspaceId),
        isNull(invites.accepted_at),
        gt(invites.expires_at, now),
      ),
    );
  if (m + i >= e.maxSeats) throw upgrade(`All ${e.maxSeats} seats are taken.`);
  return e;
}

export { PLANS };
