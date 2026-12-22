import { handler } from "@/lib/server/api";
import { handleRazorpayWebhook } from "@/lib/server/billing";

export const runtime = "nodejs";

/** Razorpay webhooks: signature-checked, idempotent by x-razorpay-event-id. */
export const POST = handler(async (req) => Response.json(await handleRazorpayWebhook(await req.text(), req.headers)));
