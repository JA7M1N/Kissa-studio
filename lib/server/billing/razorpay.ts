import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { AppError } from "../errors";

/**
 * Minimal Razorpay REST client (Basic auth key_id:key_secret). Docs checked 2026-12-23:
 * Subscriptions, Orders, Plans; webhook X-Razorpay-Signature = HMAC-SHA256(raw body,
 * webhook secret); x-razorpay-event-id is unique per event.
 */
type FetchFn = typeof fetch;
const BASE = "https://api.razorpay.com/v1";

export interface RzSubscription {
  id: string;
  plan_id: string;
  status: string;
  quantity?: number;
  current_start?: number | null;
  current_end?: number | null;
  short_url?: string;
  notes?: Record<string, string>;
}
export interface RzOrder {
  id: string;
  amount: number;
  currency: string;
  receipt?: string;
  status: string;
  notes?: Record<string, string>;
}

export interface Razorpay {
  keyId: string;
  createPlan(p: {
    period: "monthly" | "yearly";
    interval: number;
    item: { name: string; amount: number; currency: "INR"; description?: string };
    notes?: Record<string, string>;
  }): Promise<{ id: string }>;
  createSubscription(p: {
    plan_id: string;
    quantity: number;
    total_count: number;
    customer_notify?: 0 | 1;
    notes?: Record<string, string>;
  }): Promise<RzSubscription>;
  updateSubscription(
    id: string,
    p: { quantity?: number; plan_id?: string; schedule_change_at?: "now" | "cycle_end" },
  ): Promise<RzSubscription>;
  cancelSubscription(id: string, atCycleEnd: boolean): Promise<RzSubscription>;
  createOrder(p: {
    amount: number;
    currency: "INR";
    receipt: string;
    notes?: Record<string, string>;
  }): Promise<RzOrder>;
}

export class RazorpayError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "RazorpayError";
  }
}

export function razorpay(keyId: string, keySecret: string, fetchFn: FetchFn = fetch): Razorpay {
  const auth = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;
  async function call<T>(path: string, method: string, body?: unknown): Promise<T> {
    const res = await fetchFn(`${BASE}${path}`, {
      method,
      headers: { Authorization: auth, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const j = (await res.json().catch(() => ({}))) as T & { error?: { description?: string } };
    if (!res.ok)
      throw new RazorpayError(
        `Razorpay ${res.status}: ${j.error?.description ?? "request failed"}`,
        res.status,
      );
    return j;
  }
  return {
    keyId,
    createPlan: (p) => call("/plans", "POST", p),
    createSubscription: (p) => call("/subscriptions", "POST", p),
    updateSubscription: (id, p) => call(`/subscriptions/${encodeURIComponent(id)}`, "PATCH", p),
    cancelSubscription: (id, atCycleEnd) =>
      call(`/subscriptions/${encodeURIComponent(id)}/cancel`, "POST", {
        cancel_at_cycle_end: atCycleEnd ? 1 : 0,
      }),
    createOrder: (p) => call("/orders", "POST", p),
  };
}

function hmacEquals(message: string, secret: string, signature: string | null | undefined) {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(message).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

export const verifyWebhookSignature = (rawBody: string, signature: string | null, secret: string) =>
  hmacEquals(rawBody, secret, signature);

/** Checkout success for a subscription: HMAC(payment_id|subscription_id, key_secret). */
export const verifySubscriptionPayment = (
  p: { razorpay_payment_id: string; razorpay_subscription_id: string; razorpay_signature: string },
  keySecret: string,
) =>
  hmacEquals(
    `${p.razorpay_payment_id}|${p.razorpay_subscription_id}`,
    keySecret,
    p.razorpay_signature,
  );

/** Checkout success for an order: HMAC(order_id|payment_id, key_secret). */
export const verifyOrderPayment = (
  p: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string },
  keySecret: string,
) => hmacEquals(`${p.razorpay_order_id}|${p.razorpay_payment_id}`, keySecret, p.razorpay_signature);

export function requireKeys(e: { RAZORPAY_KEY_ID?: string; RAZORPAY_KEY_SECRET?: string }) {
  if (!e.RAZORPAY_KEY_ID || !e.RAZORPAY_KEY_SECRET)
    throw new AppError("CONFLICT", "Payments aren't configured (Razorpay keys)");
  return { id: e.RAZORPAY_KEY_ID, secret: e.RAZORPAY_KEY_SECRET };
}
