import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import {
  creditOrders,
  invoices,
  members,
  notifications,
  subscriptions,
  webhookEvents,
  workspaces,
} from "@/db/schema";
import { can } from "@/lib/authz";
import {
  financialYear,
  gstSplit,
  packPrice,
  PAID_PLANS,
  planPrice,
  PLANS,
  type PlanCode,
} from "@/lib/billing/plans";
import { z } from "zod";
import { audit } from "../audit";
import * as credits from "../credits";
import { db as defaultDb, type DB } from "../db";
import type { Actor } from "../editor";
import { env } from "../env";
import { AppError } from "../errors";
import { enqueue } from "../jobs";
import { entitlementsFor } from "./entitlements";
import {
  razorpay,
  requireKeys,
  verifyOrderPayment,
  verifySubscriptionPayment,
  verifyWebhookSignature,
  type Razorpay,
  type RzSubscription,
} from "./razorpay";

export type PlanMap = Record<string, string>;

/** `${plan}:${interval}` -> Razorpay plan id, written by scripts/razorpay-setup.ts. */
export function planMap(file = path.join(process.cwd(), "config", "razorpay-plans.json")): PlanMap {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as PlanMap;
  } catch {
    return {};
  }
}

function defaultRz(): Razorpay {
  const k = requireKeys(env());
  return razorpay(k.id, k.secret);
}

function assertBilling(actor: Actor) {
  if (!can({ role: actor.role }, "manage_billing"))
    throw new AppError("FORBIDDEN", "Only owners and admins manage billing");
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

export async function billingOverview(workspaceId: string, database: DB = defaultDb()) {
  const [ws] = await database.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  if (!ws) throw new AppError("NOT_FOUND", "Workspace not found");
  const [sub] = await database
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.workspace_id, workspaceId))
    .orderBy(desc(subscriptions.created_at))
    .limit(1);
  const [{ seatsUsed }] = await database
    .select({ seatsUsed: count() })
    .from(members)
    .where(eq(members.workspace_id, workspaceId));
  const [ent, bal, ledger, usage, inv] = await Promise.all([
    entitlementsFor(workspaceId, database),
    credits.balance(workspaceId, database),
    credits.ledgerFor(workspaceId, database, 50),
    credits.usageByDay(workspaceId, 30, database),
    database
      .select()
      .from(invoices)
      .where(eq(invoices.workspace_id, workspaceId))
      .orderBy(desc(invoices.created_at))
      .limit(50),
  ]);
  return {
    workspace: {
      id: ws.id,
      plan: ws.plan,
      trial_ends_at: ws.trial_ends_at,
      gstin: ws.gstin,
      billing: ws.billing,
    },
    entitlements: ent,
    subscription: sub ?? null,
    seats_used: seatsUsed,
    balance: bal,
    ledger,
    usage,
    invoices: inv,
    plans: PAID_PLANS.map((code) => ({
      code,
      ...PLANS.plans[code],
      monthly: planPrice(code, PLANS.plans[code].min_seats),
    })),
    packs: PLANS.packs.map((p) => packPrice(p.code)!),
  };
}

export const billingDetailsInput = z.object({
  name: z.string().trim().min(2).max(200),
  address: z.string().trim().max(500).optional(),
  state: z.string().regex(/^\d{2}$/, "Use the 2-digit GST state code"),
  email: z
    .email()
    .max(320)
    .optional()
    .or(z.literal("").transform(() => undefined)),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "That doesn't look like a GSTIN")
    .optional()
    .or(z.literal("").transform(() => undefined)),
});

export async function updateBillingDetails(actor: Actor, raw: unknown, database: DB = defaultDb()) {
  assertBilling(actor);
  const i = billingDetailsInput.parse(raw);
  await database
    .update(workspaces)
    .set({
      billing: { name: i.name, address: i.address, state: i.state, email: i.email },
      gstin: i.gstin ?? null,
    })
    .where(eq(workspaces.id, actor.workspaceId));
  await audit(
    {
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      action: "billing.details_updated",
      payload: { state: i.state, gstin: Boolean(i.gstin) },
    },
    database,
  );
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Subscriptions
// ---------------------------------------------------------------------------

export const subscribeInput = z.object({
  plan: z.enum(PAID_PLANS as [PlanCode, ...PlanCode[]]),
  seats: z.number().int().min(1).max(500).default(1),
  interval: z.enum(["monthly", "yearly"]).default("monthly"),
});

export async function startSubscription(
  actor: Actor,
  raw: unknown,
  deps: { database?: DB; rz?: Razorpay; plans?: PlanMap } = {},
) {
  assertBilling(actor);
  const database = deps.database ?? defaultDb();
  const i = subscribeInput.parse(raw);
  const def = PLANS.plans[i.plan];
  if (i.interval === "yearly" && !def.yearly_price_paise)
    throw new AppError("BAD_REQUEST", "That plan is monthly only");
  const seats = def.per_seat ? Math.max(def.min_seats, i.seats) : 1;
  const planId = (deps.plans ?? planMap())[`${i.plan}:${i.interval}`];
  if (!planId)
    throw new AppError(
      "CONFLICT",
      "This plan isn't set up in Razorpay yet (run pnpm razorpay:setup)",
    );
  const [{ used }] = await database
    .select({ used: count() })
    .from(members)
    .where(eq(members.workspace_id, actor.workspaceId));
  if (def.per_seat && seats < used)
    throw new AppError("BAD_REQUEST", `You have ${used} members; choose at least ${used} seats`);
  const rz = deps.rz ?? defaultRz();
  const sub = await rz.createSubscription({
    plan_id: planId,
    quantity: seats,
    total_count: i.interval === "yearly" ? 10 : 120,
    customer_notify: 1,
    notes: { workspace_id: actor.workspaceId, plan: i.plan, interval: i.interval },
  });
  await database.insert(subscriptions).values({
    workspace_id: actor.workspaceId,
    razorpay_subscription_id: sub.id,
    razorpay_plan_id: planId,
    plan_code: i.plan,
    seats,
    interval: i.interval,
    status: sub.status ?? "created",
    short_url: sub.short_url ?? null,
  });
  await audit(
    {
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      action: "billing.subscription_started",
      payload: { plan: i.plan, seats, interval: i.interval },
    },
    database,
  );
  return {
    subscription_id: sub.id,
    key_id: rz.keyId,
    short_url: sub.short_url ?? null,
    amount: planPrice(i.plan, seats, i.interval),
  };
}

async function currentSub(database: DB, workspaceId: string) {
  const [sub] = await database
    .select()
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.workspace_id, workspaceId),
        inArray(subscriptions.status, ["active", "authenticated", "pending"]),
      ),
    )
    .orderBy(desc(subscriptions.created_at))
    .limit(1);
  if (!sub?.razorpay_subscription_id) throw new AppError("CONFLICT", "No active subscription");
  return sub;
}

export async function changeSeats(
  actor: Actor,
  seats: number,
  deps: { database?: DB; rz?: Razorpay } = {},
) {
  assertBilling(actor);
  const database = deps.database ?? defaultDb();
  const sub = await currentSub(database, actor.workspaceId);
  const def = PLANS.plans[sub.plan_code as PlanCode];
  if (!def?.per_seat) throw new AppError("BAD_REQUEST", "This plan isn't priced per seat");
  const [{ used }] = await database
    .select({ used: count() })
    .from(members)
    .where(eq(members.workspace_id, actor.workspaceId));
  if (!Number.isInteger(seats) || seats < Math.max(def.min_seats, used))
    throw new AppError("BAD_REQUEST", `Choose at least ${Math.max(def.min_seats, used)} seats`);
  await (deps.rz ?? defaultRz()).updateSubscription(sub.razorpay_subscription_id!, {
    quantity: seats,
    schedule_change_at: "now",
  });
  await database.update(subscriptions).set({ seats }).where(eq(subscriptions.id, sub.id));
  await audit(
    {
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      action: "billing.seats_changed",
      payload: { from: sub.seats, to: seats },
    },
    database,
  );
  return { seats };
}

export async function cancelSubscription(
  actor: Actor,
  deps: { database?: DB; rz?: Razorpay } = {},
) {
  assertBilling(actor);
  const database = deps.database ?? defaultDb();
  const sub = await currentSub(database, actor.workspaceId);
  await (deps.rz ?? defaultRz()).cancelSubscription(sub.razorpay_subscription_id!, true);
  await database
    .update(subscriptions)
    .set({ cancel_at_period_end: true })
    .where(eq(subscriptions.id, sub.id));
  await audit(
    {
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      action: "billing.subscription_cancelled",
      payload: { at_period_end: true },
    },
    database,
  );
  return { cancel_at_period_end: true, current_period_end: sub.current_period_end };
}

// ---------------------------------------------------------------------------
// Credit packs (Orders)
// ---------------------------------------------------------------------------

export async function buyPack(
  actor: Actor,
  code: string,
  deps: { database?: DB; rz?: Razorpay } = {},
) {
  assertBilling(actor);
  const database = deps.database ?? defaultDb();
  const p = packPrice(code);
  if (!p) throw new AppError("BAD_REQUEST", "Unknown credit pack");
  const rz = deps.rz ?? defaultRz();
  const order = await rz.createOrder({
    amount: p.gross_paise,
    currency: "INR",
    receipt: `pack-${Date.now()}`,
    notes: { workspace_id: actor.workspaceId, pack: p.code, minutes: String(p.minutes) },
  });
  await database
    .insert(creditOrders)
    .values({
      workspace_id: actor.workspaceId,
      razorpay_order_id: order.id,
      pack_code: p.code,
      minutes: p.minutes,
      amount_paise: p.gross_paise,
      created_by: actor.userId,
    });
  await audit(
    {
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      action: "billing.pack_ordered",
      payload: { pack: p.code, amount_paise: p.gross_paise },
    },
    database,
  );
  return { order_id: order.id, amount: p.gross_paise, currency: "INR", key_id: rz.keyId };
}

/** Checkout handler callback: verify the signature; the webhook grants and activates. */
export async function verifyCheckout(
  actor: Actor,
  raw: Record<string, string>,
  deps: { database?: DB; keySecret?: string } = {},
) {
  const database = deps.database ?? defaultDb();
  const secret = deps.keySecret ?? requireKeys(env()).secret;
  if (raw.razorpay_subscription_id) {
    if (!verifySubscriptionPayment(raw as never, secret))
      throw new AppError("BAD_REQUEST", "Payment signature mismatch");
    await database
      .update(subscriptions)
      .set({
        status: sql`case when ${subscriptions.status} = 'created' then 'authenticated' else ${subscriptions.status} end`,
      })
      .where(
        and(
          eq(subscriptions.workspace_id, actor.workspaceId),
          eq(subscriptions.razorpay_subscription_id, raw.razorpay_subscription_id),
        ),
      );
    return { ok: true, kind: "subscription" };
  }
  if (!verifyOrderPayment(raw as never, secret))
    throw new AppError("BAD_REQUEST", "Payment signature mismatch");
  return { ok: true, kind: "order" };
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

type WebhookBody = {
  event: string;
  payload: {
    subscription?: { entity: RzSubscription };
    payment?: {
      entity: {
        id: string;
        amount: number;
        currency: string;
        status: string;
        order_id?: string | null;
        subscription_id?: string | null;
        email?: string;
        error_description?: string | null;
        notes?: Record<string, string>;
      };
    };
    order?: { entity: { id: string; amount: number } };
  };
};

type After = (() => Promise<unknown>)[];

const tsOrNull = (s?: number | null) => (s ? new Date(s * 1000) : null);

async function upsertSubscription(tx: DB, ent: RzSubscription) {
  const [existing] = await tx
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.razorpay_subscription_id, ent.id));
  const workspaceId = existing?.workspace_id ?? ent.notes?.workspace_id;
  if (!workspaceId) return null;
  const plan = (existing?.plan_code ?? ent.notes?.plan ?? "studio") as PlanCode;
  const fields = {
    status: ent.status,
    seats: ent.quantity ?? existing?.seats ?? 1,
    current_period_start: tsOrNull(ent.current_start),
    current_period_end: tsOrNull(ent.current_end),
    razorpay_plan_id: ent.plan_id,
  };
  if (existing) await tx.update(subscriptions).set(fields).where(eq(subscriptions.id, existing.id));
  else
    await tx
      .insert(subscriptions)
      .values({
        workspace_id: workspaceId,
        razorpay_subscription_id: ent.id,
        plan_code: plan,
        interval: ent.notes?.interval ?? "monthly",
        ...fields,
      });
  return { workspaceId, plan };
}

async function setPlan(tx: DB, workspaceId: string, plan: string) {
  await tx.update(workspaces).set({ plan }).where(eq(workspaces.id, workspaceId));
}

/** One invoice per captured payment (idempotent on payment id), with the GST split. */
export async function createInvoice(
  tx: DB,
  p: {
    workspaceId: string;
    paymentId: string;
    amount: number;
    description: string;
    orderId?: string | null;
    subscriptionId?: string | null;
    now?: Date;
  },
): Promise<string | null> {
  const [dup] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(eq(invoices.razorpay_payment_id, p.paymentId));
  if (dup) return null;
  const [ws] = await tx
    .select({ name: workspaces.name, gstin: workspaces.gstin, billing: workspaces.billing })
    .from(workspaces)
    .where(eq(workspaces.id, p.workspaceId));
  const e = (() => {
    try {
      return env();
    } catch {
      return {
        BUSINESS_STATE: process.env.BUSINESS_STATE,
        INVOICE_PREFIX: process.env.INVOICE_PREFIX,
      } as ReturnType<typeof env>;
    }
  })();
  const split = gstSplit(p.amount, e.BUSINESS_STATE ?? "27", {
    gstin: ws?.gstin,
    state: ws?.billing?.state,
  });
  const [{ seq }] = await tx.execute<{ seq: string }>(
    sql`select nextval('public.invoice_number_seq')::text as seq`,
  );
  const number = `${e.INVOICE_PREFIX ?? "KS/"}${financialYear(p.now ?? new Date())}/${String(seq).padStart(6, "0")}`;
  const [row] = await tx
    .insert(invoices)
    .values({
      workspace_id: p.workspaceId,
      razorpay_payment_id: p.paymentId,
      razorpay_order_id: p.orderId ?? null,
      razorpay_subscription_id: p.subscriptionId ?? null,
      amount_paise: p.amount,
      gst_paise: split.cgst_paise + split.sgst_paise + split.igst_paise,
      taxable_paise: split.taxable_paise,
      cgst_paise: split.cgst_paise,
      sgst_paise: split.sgst_paise,
      igst_paise: split.igst_paise,
      place_of_supply: split.place_of_supply,
      description: p.description,
      number,
      customer: {
        name: ws?.billing?.name ?? ws?.name,
        gstin: ws?.gstin ?? null,
        address: ws?.billing?.address ?? null,
        state: ws?.billing?.state ?? null,
        email: ws?.billing?.email ?? null,
      },
    })
    .returning({ id: invoices.id });
  return row.id;
}

async function processEvent(tx: DB, body: WebhookBody, after: After, send: typeof enqueue) {
  const sub = body.payload.subscription?.entity;
  const pay = body.payload.payment?.entity;
  switch (body.event) {
    case "subscription.authenticated":
    case "subscription.activated":
    case "subscription.resumed":
    case "subscription.updated":
    case "subscription.pending": {
      if (!sub) return;
      const r = await upsertSubscription(tx, sub);
      if (r && sub.status === "active") await setPlan(tx, r.workspaceId, r.plan);
      return;
    }
    case "subscription.charged": {
      if (!sub) return;
      const r = await upsertSubscription(tx, sub);
      if (!r) return;
      await setPlan(tx, r.workspaceId, r.plan);
      const minutes = PLANS.plans[r.plan]?.included_minutes ?? 0;
      if (minutes > 0)
        await credits.grant(
          {
            workspaceId: r.workspaceId,
            ms: minutes * 60_000,
            reason: "plan_grant",
            ref: `sub:${sub.id}:${sub.current_start ?? pay?.id}`,
            expiresAt: tsOrNull(sub.current_end),
            note: `${PLANS.plans[r.plan].name}: included minutes`,
          },
          tx,
        );
      if (pay) {
        const inv = await createInvoice(tx, {
          workspaceId: r.workspaceId,
          paymentId: pay.id,
          amount: pay.amount,
          description: `${PLANS.plans[r.plan]?.name ?? r.plan} subscription (${sub.quantity ?? 1} seat${(sub.quantity ?? 1) > 1 ? "s" : ""})`,
          subscriptionId: sub.id,
        });
        if (inv) after.push(() => send("billing.invoice", { invoiceId: inv }, { retryLimit: 3 }));
      }
      await audit(
        {
          workspaceId: r.workspaceId,
          actorId: null,
          action: "billing.subscription_charged",
          payload: { plan: r.plan, amount_paise: pay?.amount ?? 0, minutes },
        },
        tx,
      );
      return;
    }
    case "subscription.halted":
    case "subscription.cancelled":
    case "subscription.completed": {
      if (!sub) return;
      const r = await upsertSubscription(tx, sub);
      if (r) {
        await setPlan(tx, r.workspaceId, "free_hookcheck");
        await audit(
          {
            workspaceId: r.workspaceId,
            actorId: null,
            action: `billing.${body.event}`,
            payload: {},
          },
          tx,
        );
      }
      return;
    }
    case "payment.captured":
    case "order.paid": {
      const orderId = pay?.order_id ?? body.payload.order?.entity.id;
      if (!pay || !orderId) return;
      const [order] = await tx
        .select()
        .from(creditOrders)
        .where(eq(creditOrders.razorpay_order_id, orderId));
      if (!order) return; // subscription payments are handled by subscription.charged
      if (order.status !== "paid")
        await tx.update(creditOrders).set({ status: "paid" }).where(eq(creditOrders.id, order.id));
      await credits.grant(
        {
          workspaceId: order.workspace_id,
          ms: order.minutes * 60_000,
          reason: "purchase",
          ref: order.razorpay_order_id,
          note: `Credit pack ${order.pack_code}`,
        },
        tx,
      );
      const inv = await createInvoice(tx, {
        workspaceId: order.workspace_id,
        paymentId: pay.id,
        amount: pay.amount,
        description: `Localization credits: ${order.minutes.toLocaleString("en-IN")} minutes`,
        orderId,
      });
      if (inv) after.push(() => send("billing.invoice", { invoiceId: inv }, { retryLimit: 3 }));
      await audit(
        {
          workspaceId: order.workspace_id,
          actorId: null,
          action: "billing.pack_paid",
          payload: { pack: order.pack_code, minutes: order.minutes },
        },
        tx,
      );
      return;
    }
    case "payment.failed": {
      if (!pay) return;
      let workspaceId = pay.notes?.workspace_id;
      if (!workspaceId && pay.order_id)
        workspaceId = (
          await tx
            .select({ w: creditOrders.workspace_id })
            .from(creditOrders)
            .where(eq(creditOrders.razorpay_order_id, pay.order_id))
        )[0]?.w;
      if (!workspaceId && pay.subscription_id)
        workspaceId = (
          await tx
            .select({ w: subscriptions.workspace_id })
            .from(subscriptions)
            .where(eq(subscriptions.razorpay_subscription_id, pay.subscription_id))
        )[0]?.w;
      if (!workspaceId) return;
      const admins = await tx
        .select({ user_id: members.user_id })
        .from(members)
        .where(
          and(eq(members.workspace_id, workspaceId), inArray(members.role, ["owner", "admin"])),
        );
      if (admins.length)
        await tx
          .insert(notifications)
          .values(
            admins.map((a) => ({
              workspace_id: workspaceId!,
              user_id: a.user_id,
              kind: "payment_failed",
              payload: { amount_paise: pay.amount, reason: pay.error_description ?? null },
            })),
          );
      await audit(
        {
          workspaceId,
          actorId: null,
          action: "billing.payment_failed",
          payload: { amount_paise: pay.amount, reason: pay.error_description ?? null },
        },
        tx,
      );
      return;
    }
    default:
      return;
  }
}

/** Razorpay webhook: verify, dedupe by event id, process in one transaction. Retries are safe. */
export async function handleRazorpayWebhook(
  rawBody: string,
  headers: Headers,
  deps: { database?: DB; secret?: string; enqueueFn?: typeof enqueue } = {},
) {
  const secret = deps.secret ?? env().RAZORPAY_WEBHOOK_SECRET;
  if (!verifyWebhookSignature(rawBody, headers.get("x-razorpay-signature"), secret))
    throw new AppError("UNAUTHENTICATED", "Bad signature");
  let body: WebhookBody;
  try {
    body = JSON.parse(rawBody) as WebhookBody;
  } catch {
    throw new AppError("BAD_REQUEST", "Invalid JSON");
  }
  const eventId =
    headers.get("x-razorpay-event-id") ??
    `${body.event}:${body.payload.payment?.entity.id ?? body.payload.subscription?.entity.id ?? ""}:${(body as { created_at?: number }).created_at ?? ""}`;
  const database = deps.database ?? defaultDb();
  const after: After = [];
  const send = deps.enqueueFn ?? enqueue;
  const result = await database.transaction(async (tx) => {
    await tx
      .insert(webhookEvents)
      .values({ id: eventId, provider: "razorpay", event: body.event, payload: body })
      .onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(webhookEvents)
      .where(eq(webhookEvents.id, eventId))
      .for("update");
    if (row?.processed_at) return { duplicate: true as const };
    await processEvent(tx as unknown as DB, body, after, send);
    await tx
      .update(webhookEvents)
      .set({ processed_at: new Date(), error: null })
      .where(eq(webhookEvents.id, eventId));
    return { ok: true as const, event: body.event };
  });
  for (const f of after) await f();
  return result;
}
