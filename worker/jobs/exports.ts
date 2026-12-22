import type { Job } from "pg-boss";
import { gateway } from "@/lib/server/llm";
import { runExport, type ExportJob } from "../exports/run";
import type { JobContext } from "../registry";

/** 'export.run': PDF, Fountain, Excel, JSON or the writers' package ZIP. */
export async function exportRun(job: Job<ExportJob>, ctx: JobContext) {
  return runExport(job.data, { gateway: gateway(), onProgress: ctx.progress });
}
