import type { Job } from "pg-boss";
import { logger } from "@/lib/log";
import type { JobContext } from "../registry";

export async function healthPing(job: Job<{ note?: string }>, ctx: JobContext) {
  logger.info({ jobId: job.id, data: job.data }, "health.ping received");
  await ctx.progress(100);
  return { ok: true as const };
}
