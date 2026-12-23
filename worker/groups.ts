import { JOB_NAMES, type JobName } from "@/lib/server/jobs";

/**
 * Two worker process groups in production (Prompt 20):
 * - jobs: LLM, TTS, exports, crons. Concurrency 4.
 * - media: ffmpeg and lip-sync. Concurrency 2, bigger machines.
 * "all" (the default) runs everything in one process for development.
 */
export type WorkerGroup = "all" | "jobs" | "media";

export const MEDIA_QUEUES: readonly JobName[] = ["media.probe", "dub.episode", "lipsync.segments", "lipsync.splice", "loc.package"];

export const GROUP_CONCURRENCY: Record<WorkerGroup, number> = { all: 4, jobs: 4, media: 2 };

export function parseGroup(v: string | undefined): WorkerGroup {
  if (!v) return "all";
  if (v === "all" || v === "jobs" || v === "media") return v;
  throw new Error(`WORKER_GROUP must be jobs, media or all (got "${v}")`);
}

export function queuesFor(group: WorkerGroup): JobName[] {
  if (group === "all") return [...JOB_NAMES];
  const media = new Set(MEDIA_QUEUES);
  return JOB_NAMES.filter((n) => (group === "media" ? media.has(n) : !media.has(n)));
}

/** Crons are scheduled by exactly one group so they don't double-fire. */
export function schedulesCrons(group: WorkerGroup): boolean {
  return group !== "media";
}
