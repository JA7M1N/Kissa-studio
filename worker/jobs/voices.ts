import type { Job } from "pg-boss";
import { gateway } from "@/lib/server/llm";
import { ttsProviders } from "@/lib/server/tts";
import { ensureVoiceProfiles, generateSamples } from "@/lib/server/voices";
import type { JobContext } from "../registry";

/** 'voice.profiles': target voice attributes for every character without one. */
export async function voiceProfiles(job: Job<{ workspaceId: string; userId: string; seriesId: string }>, ctx: JobContext) {
  return ensureVoiceProfiles(job.data, { gateway: gateway(), onProgress: ctx.progress });
}

/** 'voice.sample': 10-second samples for library voices. */
export async function voiceSample(job: Job<{ voiceIds?: string[]; language?: string }>, ctx: JobContext) {
  return generateSamples(job.data, { providers: ttsProviders(), onProgress: ctx.progress });
}
