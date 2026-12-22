import type { Job } from "pg-boss";
import { escalateTakedowns } from "@/lib/server/compliance";
import { buildDeliveryPackage, type PackageJob } from "../package/run";
import type { JobContext } from "../registry";

export async function locPackage(job: Job<PackageJob>, ctx: JobContext) {
  return buildDeliveryPackage(job.data, { onProgress: (p) => ctx.progress(p) });
}

/** Cron (every 15 min): re-alert open takedowns close to their 2-hour SLA. */
export async function takedownEscalate() {
  return escalateTakedowns();
}

export async function billingInvoice(job: Job<{ invoiceId: string }>) {
  const { renderInvoice } = await import("../billing/invoice");
  return renderInvoice(job.data.invoiceId);
}

/** Cron (hourly): included minutes expire at period end. */
export async function creditsExpire() {
  const { expireGrants } = await import("@/lib/server/credits");
  return expireGrants();
}
