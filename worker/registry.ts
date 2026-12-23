import type { Job } from "pg-boss";
import type { JobName } from "@/lib/server/jobs";
import { beatsGenerate, beatsScore } from "./jobs/beats";
import { bibleGenerate } from "./jobs/bible";
import { healthPing } from "./jobs/health";
import { exportRun } from "./jobs/exports";
import { locSrt, locTranslate } from "./jobs/loc";
import { voiceProfiles, voiceSample } from "./jobs/voices";
import { dubEpisode, mediaProbe } from "./jobs/dub";
import { lipsyncPoll, lipsyncSegments, lipsyncSplice } from "./jobs/lipsync";
import { adminDigest, billingInvoice, creditsExpire, locPackage, publicPurge, takedownEscalate, workspaceExport, workspacePurge } from "./jobs/compliance";
import { evalEpisode, evalSeries } from "./jobs/eval";
import { scriptBatch, scriptDraft } from "./jobs/scripts";
import { styleIngest, styleRevoke } from "./jobs/style";

export interface JobContext {
  /** Record progress 0–100 for the UI (GET /api/jobs/:id). */
  progress(pct: number): Promise<void>;
}

/** Per-queue worker options (default batchSize 1). Dubbing: at most 2 jobs per workspace at once. */
export const workOptions: Partial<Record<JobName, { localConcurrency?: number; groupConcurrency?: number }>> = {
  "dub.episode": { localConcurrency: 4, groupConcurrency: 2 },
};

export type JobHandler<T = unknown, R = unknown> = (job: Job<T>, ctx: JobContext) => Promise<R>;

/** Every job name must have exactly one handler here. */
export const handlers: Record<JobName, JobHandler<never>> = {
  "health.ping": healthPing,
  "bible.generate": bibleGenerate,
  "style.ingest": styleIngest,
  "style.revoke": styleRevoke,
  "beats.generate": beatsGenerate,
  "beats.score": beatsScore,
  "script.draft": scriptDraft,
  "script.batch": scriptBatch,
  "eval.episode": evalEpisode,
  "eval.series": evalSeries,
  "export.run": exportRun,
  "loc.translate": locTranslate,
  "loc.srt": locSrt,
  "voice.profiles": voiceProfiles,
  "voice.sample": voiceSample,
  "media.probe": mediaProbe,
  "dub.episode": dubEpisode,
  "lipsync.segments": lipsyncSegments,
  "lipsync.poll": lipsyncPoll,
  "lipsync.splice": lipsyncSplice,
  "loc.package": locPackage,
  "takedown.escalate": takedownEscalate,
  "billing.invoice": billingInvoice,
  "credits.expire": creditsExpire,
  "public.purge": publicPurge,
  "admin.digest": adminDigest,
  "workspace.export": workspaceExport,
  "workspace.purge": workspacePurge,
};
