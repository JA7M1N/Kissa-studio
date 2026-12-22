import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  billableMs,
  creditCost,
  financialYear,
  getEntitlements,
  gstSplit,
  languageAllowed,
  packPrice,
  planPrice,
  stateFromGstin,
} from "@/lib/billing/plans";
import {
  razorpay,
  verifyOrderPayment,
  verifySubscriptionPayment,
  verifyWebhookSignature,
} from "@/lib/server/billing/razorpay";

vi.mock("server-only", () => ({}));

describe("entitlements", () => {
  const now = new Date("2026-12-23T00:00:00Z");
  it("trial has Studio features until it ends, then falls back to free", () => {
    const t = getEntitlements({ plan: "trial", trial_ends_at: "2027-01-01T00:00:00Z" }, null, now);
    expect(t).toMatchObject({
      trial: true,
      maxSeats: 5,
      includedMinutes: 10,
      languages: "all",
      features: { localization: true, lipsync: true },
    });
    const expired = getEntitlements(
      { plan: "trial", trial_ends_at: "2026-12-01T00:00:00Z" },
      null,
      now,
    );
    expect(expired).toMatchObject({
      plan: "free_hookcheck",
      trial: false,
      maxActiveSeries: 0,
      features: { localization: false },
    });
  });
  it("writer: 1 seat, 3 series, Hindi/Hinglish/English only", () => {
    const w = getEntitlements({ plan: "writer" }, null, now);
    expect(w).toMatchObject({
      maxSeats: 1,
      maxActiveSeries: 3,
      features: { style_memory: false, localization: false },
    });
    expect(languageAllowed(w, "hinglish")).toBe(true);
    expect(languageAllowed(w, "ta")).toBe(false);
  });
  it("studio seats follow the subscription, minimum 3", () => {
    expect(getEntitlements({ plan: "studio" }, 7, now)).toMatchObject({
      maxSeats: 7,
      includedMinutes: 30,
    });
    expect(getEntitlements({ plan: "studio" }, 1, now).maxSeats).toBe(3);
    expect(getEntitlements({ plan: "studio_unlimited" }, null, now)).toMatchObject({
      maxSeats: null,
      includedMinutes: 120,
    });
  });
});

describe("credit maths", () => {
  it("rounds usage up to the next 6 seconds and weights tiers", () => {
    expect(billableMs(90_000)).toBe(90_000); // a 90 s episode is exactly 1.5 min
    expect(billableMs(90_001)).toBe(96_000);
    expect(billableMs(0)).toBe(0);
    expect(creditCost(90_000, "dub_ai")).toBe(90_000);
    expect(creditCost(60_000, "lipsync")).toBe(400_000); // ₹1,000 vs ₹150 per min
    expect(creditCost(60_000, "subtitles_only")).toBe(20_000);
  });
  it("prices packs with discounts and GST, and plans per seat", () => {
    expect(packPrice("pack_500")).toEqual({
      code: "pack_500",
      minutes: 500,
      discount_bp: 1000,
      net_paise: 6_750_000,
      gross_paise: 7_965_000,
    });
    expect(planPrice("studio", 3)).toEqual({ net_paise: 1_050_000, gross_paise: 1_239_000 });
    expect(planPrice("writer", 1, "yearly").net_paise).toBe(499_900);
  });
});

describe("GST", () => {
  it("splits CGST+SGST inside the business state and IGST outside", () => {
    // ₹4,130 incl. GST = ₹3,500 + ₹630
    expect(gstSplit(413_000, "27", { gstin: "27ABCDE1234F1Z5" })).toEqual({
      taxable_paise: 350_000,
      cgst_paise: 31_500,
      sgst_paise: 31_500,
      igst_paise: 0,
      total_paise: 413_000,
      intra_state: true,
      place_of_supply: "27",
    });
    expect(gstSplit(413_000, "27", { gstin: "29ABCDE1234F1Z5" })).toMatchObject({
      igst_paise: 63_000,
      cgst_paise: 0,
      intra_state: false,
      place_of_supply: "29",
    });
    expect(gstSplit(413_000, "27", { state: "07" })).toMatchObject({
      igst_paise: 63_000,
      place_of_supply: "07",
    });
    expect(stateFromGstin("bad")).toBeNull();
  });
  it("numbers invoices by Indian financial year (IST)", () => {
    expect(financialYear(new Date("2027-03-31T18:00:00Z"))).toBe("2026-27");
    expect(financialYear(new Date("2027-03-31T18:31:00Z"))).toBe("2027-28"); // 1 April 00:01 IST
  });
});

describe("Razorpay signatures and client", () => {
  const secret = "whsec";
  it("verifies webhook and checkout signatures", () => {
    const body = '{"event":"payment.captured"}';
    const sig = createHmac("sha256", secret).update(body).digest("hex");
    expect(verifyWebhookSignature(body, sig, secret)).toBe(true);
    expect(verifyWebhookSignature(body + " ", sig, secret)).toBe(false);
    expect(verifyWebhookSignature(body, null, secret)).toBe(false);
    const s1 = createHmac("sha256", "key").update("pay_1|sub_1").digest("hex");
    expect(
      verifySubscriptionPayment(
        { razorpay_payment_id: "pay_1", razorpay_subscription_id: "sub_1", razorpay_signature: s1 },
        "key",
      ),
    ).toBe(true);
    const s2 = createHmac("sha256", "key").update("order_1|pay_1").digest("hex");
    expect(
      verifyOrderPayment(
        { razorpay_order_id: "order_1", razorpay_payment_id: "pay_1", razorpay_signature: s2 },
        "key",
      ),
    ).toBe(true);
    expect(
      verifyOrderPayment(
        { razorpay_order_id: "order_2", razorpay_payment_id: "pay_1", razorpay_signature: s2 },
        "key",
      ),
    ).toBe(false);
  });
  it("calls the REST API with basic auth", async () => {
    const f = vi.fn(async (_u: string | URL | Request, _i?: RequestInit) =>
      Response.json({ id: "sub_1", status: "created", plan_id: "plan_1" }),
    );
    const rz = razorpay("rzp_test", "sec", f as unknown as typeof fetch);
    await rz.createSubscription({ plan_id: "plan_1", quantity: 3, total_count: 120 });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://api.razorpay.com/v1/subscriptions");
    expect((init!.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from("rzp_test:sec").toString("base64")}`,
    );
    expect(JSON.parse(init!.body as string)).toMatchObject({ quantity: 3 });
  });
});
