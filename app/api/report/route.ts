import { headers } from "next/headers";
import { handler, readJson } from "@/lib/server/api";
import { rateLimitReport, submitTakedown } from "@/lib/server/compliance";

/** Public takedown report (no login). 2-hour SLA starts now; on-call is alerted at once. */
export const POST = handler(async (req) => {
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "unknown";
  rateLimitReport(ip);
  const r = await submitTakedown(await readJson(req), { ip });
  return Response.json({ id: r.id, sla_due_at: r.sla_due_at }, { status: 201 });
});
