import type { Job } from "pg-boss";
import { runBeatChain, runBeatScore, type BeatJobData } from "@/lib/server/beats";
import { gateway } from "@/lib/server/llm";
import type { JobContext } from "../registry";

/** 'beats.generate': allocate → generate in batches of 10 → score in batches of 15. */
export async function beatsGenerate(job: Job<BeatJobData>, ctx: JobContext) {
  return runBeatChain(job.data, { gateway: gateway(), onProgress: ctx.progress });
}

/** 'beats.score': re-score every beat of a series. */
export async function beatsScore(job: Job<BeatJobData>, ctx: JobContext) {
  return runBeatScore(job.data, { gateway: gateway(), onProgress: ctx.progress });
}
