import type { Job } from "pg-boss";
import { draftBatch, draftEpisode, type BatchJobData, type DraftJobData } from "@/lib/server/scripts";
import { gateway } from "@/lib/server/llm";
import type { JobContext } from "../registry";

/** 'script.draft': one episode through draft → script check → length guard → register pass → continuity. */
export async function scriptDraft(job: Job<DraftJobData>, ctx: JobContext) {
  return draftEpisode(job.data, { gateway: gateway(), onProgress: ctx.progress });
}

/** 'script.batch': several episodes, sequentially in episode order. */
export async function scriptBatch(job: Job<BatchJobData>, ctx: JobContext) {
  return draftBatch(job.data, { gateway: gateway(), onProgress: ctx.progress });
}
