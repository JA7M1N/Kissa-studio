import type { Job } from "pg-boss";
import type { DubJobData } from "@/lib/server/dub";
import { gateway } from "@/lib/server/llm";
import { ttsProviders } from "@/lib/server/tts";
import { probeAsset, runDub } from "../dub/run";
import type { JobContext } from "../registry";

/** 'dub.episode': TTS per line, timing fit, stem, mix, MP4, SRT. */
export async function dubEpisode(job: Job<DubJobData>, ctx: JobContext) {
  return runDub(job.data, { gateway: gateway(), providers: ttsProviders(), onProgress: ctx.progress });
}

/** 'media.probe': ffprobe an uploaded source file. */
export async function mediaProbe(job: Job<{ workspaceId: string; assetId: string }>, ctx: JobContext) {
  const out = await probeAsset(job.data);
  await ctx.progress(100);
  return out;
}
