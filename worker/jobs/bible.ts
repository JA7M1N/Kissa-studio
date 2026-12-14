import type { Job } from "pg-boss";
import { runBibleChain, type BibleJobData } from "@/lib/server/bible";
import { gateway } from "@/lib/server/llm";
import type { JobContext } from "../registry";

/** 'bible.generate': premise → characters → world_arc → twists → glossary → consistency. */
export async function bibleGenerate(job: Job<BibleJobData>, ctx: JobContext) {
  const result = await runBibleChain(job.data, {
    gateway: gateway(),
    onStep: (_step, i, total) => ctx.progress((i / total) * 100),
  });
  await ctx.progress(100);
  return result;
}
