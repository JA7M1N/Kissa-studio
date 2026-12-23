import { headers } from "next/headers";
import { handler, readJson } from "@/lib/server/api";
import { rateLimitReport, submitTakedown } from "@/lib/server/compliance";
import { AppError } from "@/lib/server/errors";
import { hashIp } from "@/lib/server/public-tools";
import { hit } from "@/lib/server/rate-limit";

/** Public takedown report (no login). 2-hour SLA starts now; on-call is alerted at once. */
export const POST = handler(async (req) => {
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "unknown";
  rateLimitReport(ip);
  // Shared across web instances (the in-memory check above is per instance).
  if ((await hit(`report:${hashIp(ip)}`)) > 5) throw new AppError("RATE_LIMITED", "Too many reports from this address. Email us instead.");
  const r = await submitTakedown(await readJson(req), { ip });
  return Response.json({ id: r.id, sla_due_at: r.sla_due_at }, { status: 201 });
});
