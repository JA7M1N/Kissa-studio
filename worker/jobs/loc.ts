import type { Job } from "pg-boss";
import { gateway } from "@/lib/server/llm";
import { defaultTranslator, exportSubtitles, translateEpisode, type SrtJob, type TranslateJob } from "@/lib/server/localization";
import type { JobContext } from "../registry";

/** 'loc.translate': one episode, Sarvam first with LLM fallback, glossary locked. */
export async function locTranslate(job: Job<TranslateJob>, ctx: JobContext) {
  return translateEpisode(job.data, { gateway: gateway(), translator: await defaultTranslator(), onProgress: ctx.progress });
}

/** 'loc.srt': per-episode SRT + ASS sidecars in a ZIP. */
export async function locSrt(job: Job<SrtJob>, ctx: JobContext) {
  return exportSubtitles(job.data, { gateway: gateway(), translator: await defaultTranslator(), onProgress: ctx.progress });
}
