import type { Job } from "pg-boss";
import { env } from "@/lib/server/env";
import { syncProvider } from "@/lib/server/lipsync/sync";
import { pollSegments, spliceSegments, submitSegments, type LipsyncDeps } from "../lipsync/run";
import type { JobContext } from "../registry";

function deps(): LipsyncDeps {
  const e = env();
  if (!e.SYNC_API_KEY) throw new Error("SYNC_API_KEY is not set");
  return { provider: syncProvider(e.SYNC_API_KEY), webhookUrl: `${e.APP_URL.replace(/\/$/, "")}/api/webhooks/sync`, usdInr: e.USD_INR_RATE };
}

export async function lipsyncSegments(job: Job<{ lipsyncJobId: string; userId: string }>, ctx: JobContext) {
  const out = await submitSegments(job.data, deps());
  await ctx.progress(100);
  return out;
}

export async function lipsyncPoll(job: Job<{ lipsyncJobId: string; attempt: number }>) {
  return pollSegments(job.data, deps());
}

export async function lipsyncSplice(job: Job<{ lipsyncJobId: string }>, ctx: JobContext) {
  const out = await spliceSegments(job.data, deps());
  await ctx.progress(100);
  return out;
}
