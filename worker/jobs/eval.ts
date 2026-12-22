import type { Job } from "pg-boss";
import { evaluateEpisode, evaluateSeries, type EvalEpisodeJob, type EvalSeriesJob } from "@/lib/server/eval";
import { gateway } from "@/lib/server/llm";
import type { JobContext } from "../registry";

/** 'eval.episode': Script Doctor on one episode (judged by a different model family). */
export async function evalEpisode(job: Job<EvalEpisodeJob>, ctx: JobContext) {
  return evaluateEpisode(job.data, { gateway: gateway(), onProgress: ctx.progress });
}

/** 'eval.series': series health across all beats, scores and summaries. */
export async function evalSeries(job: Job<EvalSeriesJob>, ctx: JobContext) {
  return evaluateSeries(job.data, { gateway: gateway(), onProgress: ctx.progress });
}
