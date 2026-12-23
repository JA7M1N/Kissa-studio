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

/** Cron (hourly): Hook Checker text is deleted 24 h after the check; scores stay. */
export async function publicPurge() {
  const { purgePublicText } = await import("@/lib/server/public-tools");
  return { purged: await purgePublicText() };
}

/** Cron (daily 09:00 IST): founder digest email. */
export async function adminDigest() {
  const { sendDigest } = await import("@/lib/server/admin");
  return sendDigest();
}

/** Owner-requested ZIP of all workspace data (Prompt 20). */
export async function workspaceExport(job: Job<{ workspaceId: string; userId: string }>, ctx: JobContext) {
  const { exportWorkspaceData } = await import("@/lib/server/workspace-lifecycle");
  return exportWorkspaceData(job.data, { onProgress: (p) => ctx.progress(p) });
}

/** Cron (daily): hard-delete workspaces 30 days after the owner deleted them; prune rate-limit windows. */
export async function workspacePurge() {
  const { purgeDeletedWorkspaces } = await import("@/lib/server/workspace-lifecycle");
  const { pruneRateLimits } = await import("@/lib/server/rate-limit");
  await pruneRateLimits();
  return purgeDeletedWorkspaces();
}
