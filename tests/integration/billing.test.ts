/** Billing: credit ledger (holds, lots, expiry), Razorpay webhooks (idempotent), invoices, entitlements. */
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { balance, commit, expireGrants, grant, release, reserve } from "@/lib/server/credits";
import { buyPack, handleRazorpayWebhook, startSubscription } from "@/lib/server/billing";
import type { Razorpay } from "@/lib/server/billing/razorpay";
import { createSeries } from "@/lib/server/series";
import { createInvite } from "@/lib/server/workspaces";
import type { Actor } from "@/lib/server/editor";
import { invoiceHtml, renderInvoice } from "@/worker/billing/invoice";
import { memoryStorage } from "@/lib/server/storage";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

const SECRET = "rzp_whsec_test";
function signed(body: object, eventId: string) {
  const raw = JSON.stringify(body);
  return {
    raw,
    headers: new Headers({
      "x-razorpay-signature": createHmac("sha256", SECRET).update(raw).digest("hex"),
      "x-razorpay-event-id": eventId,
    }),
  };
}

describe.skipIf(!hasTestDb)("billing", () => {
  let ctx: ReturnType<typeof testClient>;
  let wsId: string, userId: string;
  let actor: Actor;
  const enqueueFn = vi.fn(async () => "job");
  const hook = (body: object, id: string) => {
    const { raw, headers } = signed(body, id);
    return handleRazorpayWebhook(raw, headers, { database: ctx.db, secret: SECRET, enqueueFn });
  };
  const fakeRz: Razorpay = {
    keyId: "rzp_test_x",
    createPlan: async () => ({ id: "plan_x" }),
    createSubscription: async (p) => ({
      id: "sub_test_1",
      plan_id: p.plan_id,
      status: "created",
      quantity: p.quantity,
      short_url: "https://rzp.io/i/x",
    }),
    updateSubscription: async (id, p) => ({
      id,
      plan_id: "plan_studio",
      status: "active",
      quantity: p.quantity,
    }),
    cancelSubscription: async (id) => ({ id, plan_id: "plan_studio", status: "active" }),
    createOrder: async (p) => ({
      id: "order_test_1",
      amount: p.amount,
      currency: "INR",
      status: "created",
    }),
  };

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    userId = await createAuthUser(ctx.client, "bill@test.local");
    const [ws] = await ctx.db
      .insert(s.workspaces)
      .values({
        name: "Kissa Films",
        slug: "bill-ws",
        plan: "writer",
        gstin: "29ABCDE1234F1Z5",
        billing: { name: "Kissa Films Pvt Ltd", state: "29", email: "accounts@example.com" },
      })
      .returning();
    wsId = ws.id;
    await ctx.db.insert(s.members).values({ workspace_id: wsId, user_id: userId, role: "owner" });
    actor = { workspaceId: wsId, userId, role: "owner" };
  });
  afterAll(async () => ctx?.client.end());

  it("writer plan limits: Hindi/Hinglish/English, 3 active series, 1 seat", async () => {
    const ws = { id: wsId, settings: {} };
    await expect(
      createSeries(
        { userId },
        ws,
        { concept: "A Tamil revenge saga in Madurai", genre: "revenge", language: "ta" },
        ctx.db,
      ),
    ).rejects.toMatchObject({ code: "PLAN_LIMIT" });
    for (let i = 0; i < 3; i++)
      await createSeries(
        { userId },
        ws,
        { concept: `Haveli secrets and revenge ${i}`, genre: "revenge", language: "hi" },
        ctx.db,
      );
    await expect(
      createSeries(
        { userId },
        ws,
        { concept: "One series too many for the plan", genre: "revenge", language: "hi" },
        ctx.db,
      ),
    ).rejects.toMatchObject({ code: "PLAN_LIMIT", httpStatus: 402 });
    await expect(
      createInvite({ userId }, wsId, { email: "w@test.local", role: "writer" }, ctx.db),
    ).rejects.toMatchObject({ code: "PLAN_LIMIT" });
  });

  it("ledger: holds, 6-second rounding, included minutes used first, expiry, idempotent commit", async () => {
    const periodEnd = new Date(Date.now() + 86_400_000);
    expect(
      await grant(
        {
          workspaceId: wsId,
          ms: 2 * 60_000,
          reason: "plan_grant",
          ref: "p1",
          expiresAt: periodEnd,
        },
        ctx.db,
      ),
    ).toBe(true);
    expect(
      await grant(
        {
          workspaceId: wsId,
          ms: 2 * 60_000,
          reason: "plan_grant",
          ref: "p1",
          expiresAt: periodEnd,
        },
        ctx.db,
      ),
    ).toBe(false);
    await grant({ workspaceId: wsId, ms: 10 * 60_000, reason: "purchase", ref: "order_a" }, ctx.db);
    expect(await balance(wsId, ctx.db)).toEqual({
      ledger_ms: 720_000,
      held_ms: 0,
      available_ms: 720_000,
    });

    const r = await reserve({ workspaceId: wsId, ms: 90_000, reason: "dub", ref: "dub:1" }, ctx.db);
    expect(r.credit_ms).toBe(90_000);
    expect(
      (await reserve({ workspaceId: wsId, ms: 90_000, reason: "dub", ref: "dub:1" }, ctx.db))
        .reservation,
    ).toBe(r.reservation);
    expect((await balance(wsId, ctx.db)).available_ms).toBe(630_000);
    // a 90-second episode, one language: exactly 1.5 minutes
    expect(await commit(r.reservation, 90_000, ctx.db)).toEqual({ ok: true, charged_ms: 90_000 });
    expect(await commit(r.reservation, 90_000, ctx.db)).toEqual({ ok: true, charged_ms: 90_000 });
    expect(await balance(wsId, ctx.db)).toEqual({
      ledger_ms: 630_000,
      held_ms: 0,
      available_ms: 630_000,
    });
    const lots = await ctx.db
      .select()
      .from(s.creditLedger)
      .where(eq(s.creditLedger.workspace_id, wsId));
    expect(lots.find((l) => l.ref === "p1")!.remaining_ms).toBe(30_000);
    expect(lots.find((l) => l.ref === "order_a")!.remaining_ms).toBe(600_000);

    await expect(
      reserve({ workspaceId: wsId, ms: 60_000, reason: "lipsync", ref: "ls:1" }, ctx.db),
    ).resolves.toMatchObject({ credit_ms: 400_000 });
    await expect(
      reserve({ workspaceId: wsId, ms: 60_000, reason: "lipsync", ref: "ls:2" }, ctx.db),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_CREDITS" });
    const [hold] = await ctx.db
      .select()
      .from(s.creditReservations)
      .where(eq(s.creditReservations.ref, "ls:1"));
    await release(hold.id, ctx.db);
    expect((await balance(wsId, ctx.db)).available_ms).toBe(630_000);

    // included minutes don't roll over
    expect(await expireGrants(new Date(periodEnd.getTime() + 1000), ctx.db)).toEqual({
      expired: 1,
    });
    expect(await expireGrants(new Date(periodEnd.getTime() + 1000), ctx.db)).toEqual({
      expired: 0,
    });
    expect((await balance(wsId, ctx.db)).ledger_ms).toBe(600_000);
  });

  it("subscription: checkout start, activation and charge grant 30 minutes once, with a GST invoice", async () => {
    const r = await startSubscription(
      actor,
      { plan: "studio", seats: 3 },
      { database: ctx.db, rz: fakeRz, plans: { "studio:monthly": "plan_studio" } },
    );
    expect(r).toMatchObject({
      subscription_id: "sub_test_1",
      key_id: "rzp_test_x",
      amount: { net_paise: 1_050_000, gross_paise: 1_239_000 },
    });
    const sub = {
      id: "sub_test_1",
      plan_id: "plan_studio",
      status: "active",
      quantity: 3,
      current_start: 1_798_000_000,
      current_end: 1_800_592_000,
      notes: { workspace_id: wsId, plan: "studio" },
    };
    await hook(
      { event: "subscription.activated", payload: { subscription: { entity: sub } } },
      "evt_1",
    );
    const [ws1] = await ctx.db.select().from(s.workspaces).where(eq(s.workspaces.id, wsId));
    expect(ws1.plan).toBe("studio");
    const charged = {
      event: "subscription.charged",
      payload: {
        subscription: { entity: sub },
        payment: {
          entity: { id: "pay_sub_1", amount: 1_239_000, currency: "INR", status: "captured" },
        },
      },
    };
    const before = (await balance(wsId, ctx.db)).ledger_ms;
    expect(await hook(charged, "evt_2")).toMatchObject({ ok: true });
    expect(await hook(charged, "evt_2")).toEqual({ duplicate: true });
    expect(await hook(charged, "evt_2b")).toMatchObject({ ok: true }); // same payment, new event id: still one grant, one invoice
    expect((await balance(wsId, ctx.db)).ledger_ms - before).toBe(30 * 60_000);
    const inv = await ctx.db.select().from(s.invoices).where(eq(s.invoices.workspace_id, wsId));
    expect(inv).toHaveLength(1);
    // customer GSTIN in Karnataka (29), business in Maharashtra (27): IGST
    expect(inv[0]).toMatchObject({
      amount_paise: 1_239_000,
      taxable_paise: 1_050_000,
      igst_paise: 189_000,
      cgst_paise: 0,
      place_of_supply: "29",
    });
    expect(inv[0].number).toMatch(/^KS\/20\d\d-\d\d\/\d{6}$/);
    expect(enqueueFn).toHaveBeenCalledWith(
      "billing.invoice",
      { invoiceId: inv[0].id },
      expect.anything(),
    );
    expect(enqueueFn).toHaveBeenCalledTimes(1);
  });

  it("credit pack: order then payment.captured grants once", async () => {
    const o = await buyPack(actor, "pack_500", { database: ctx.db, rz: fakeRz });
    expect(o).toMatchObject({ order_id: "order_test_1", amount: 7_965_000 });
    const before = (await balance(wsId, ctx.db)).ledger_ms;
    const cap = {
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_pack_1",
            amount: 7_965_000,
            currency: "INR",
            status: "captured",
            order_id: "order_test_1",
          },
        },
      },
    };
    await hook(cap, "evt_3");
    await hook(
      {
        ...cap,
        event: "order.paid",
        payload: { ...cap.payload, order: { entity: { id: "order_test_1", amount: 7_965_000 } } },
      },
      "evt_4",
    );
    expect((await balance(wsId, ctx.db)).ledger_ms - before).toBe(500 * 60_000);
    expect(
      (
        await ctx.db
          .select()
          .from(s.invoices)
          .where(eq(s.invoices.razorpay_order_id, "order_test_1"))
      ).length,
    ).toBe(1);
  });

  it("rejects bad signatures; cancellation drops to free; payment.failed notifies admins", async () => {
    await expect(
      handleRazorpayWebhook("{}", new Headers({ "x-razorpay-signature": "00" }), {
        database: ctx.db,
        secret: SECRET,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await hook(
      {
        event: "payment.failed",
        payload: {
          payment: {
            entity: {
              id: "pay_f",
              amount: 100,
              currency: "INR",
              status: "failed",
              subscription_id: "sub_test_1",
              error_description: "UPI declined",
            },
          },
        },
      },
      "evt_5",
    );
    const notes = await ctx.db
      .select()
      .from(s.notifications)
      .where(eq(s.notifications.workspace_id, wsId));
    expect(notes.map((n) => n.kind)).toContain("payment_failed");
    await hook(
      {
        event: "subscription.cancelled",
        payload: {
          subscription: {
            entity: { id: "sub_test_1", plan_id: "plan_studio", status: "cancelled", quantity: 3 },
          },
        },
      },
      "evt_6",
    );
    const [ws] = await ctx.db.select().from(s.workspaces).where(eq(s.workspaces.id, wsId));
    expect(ws.plan).toBe("free_hookcheck");
  });

  it("renders the invoice PDF with the right GST rows", async () => {
    const [inv] = await ctx.db
      .select()
      .from(s.invoices)
      .where(eq(s.invoices.razorpay_payment_id, "pay_sub_1"));
    const html = invoiceHtml(inv, {
      name: "Kissa Studio Pvt Ltd",
      gstin: "27AAAAA0000A1Z5",
      address: "Mumbai",
      state: "27",
    });
    expect(html).toContain("IGST @ 18%");
    expect(html).not.toContain("CGST");
    expect(
      invoiceHtml(
        { ...inv, igst_paise: 0, cgst_paise: 94_500, sgst_paise: 94_500 },
        { name: "K", gstin: "", address: "", state: "27" },
      ),
    ).toContain("SGST @ 9%");
    const email = vi.fn(async () => true);
    const store = memoryStorage();
    const out = await renderInvoice(inv.id, {
      database: ctx.db,
      storage: store,
      pdf: async () => Buffer.from("%PDF"),
      email,
      seller: { name: "K", gstin: "", address: "", state: "27" },
    });
    expect(email).toHaveBeenCalledWith(
      "accounts@example.com",
      expect.stringContaining(inv.number!),
      expect.any(String),
      expect.any(Buffer),
      expect.stringMatching(/\.pdf$/),
    );
    const [after] = await ctx.db.select().from(s.invoices).where(eq(s.invoices.id, inv.id));
    expect(after).toMatchObject({ pdf_asset_id: out.pdf_asset_id });
    expect(after.emailed_at).not.toBeNull();
  });
});
