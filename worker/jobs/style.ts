import type { Job } from "pg-boss";
import { ingestStyleAssets, purgeRevokedConsent, type StyleIngestData } from "@/lib/server/style";
import { gateway } from "@/lib/server/llm";
import { storage } from "@/lib/server/storage";
import type { JobContext } from "../registry";

/** 'style.ingest': extract → chunk → classify → embed → insert style_samples. */
export async function styleIngest(job: Job<StyleIngestData>, ctx: JobContext) {
  return ingestStyleAssets(job.data, { storage: storage(), gateway: gateway(), onProgress: ctx.progress });
}

/** 'style.revoke': delete all samples and files linked to a revoked consent record. */
export async function styleRevoke(job: Job<{ workspaceId: string; consentId: string; userId: string }>, ctx: JobContext) {
  const out = await purgeRevokedConsent(job.data, { storage: storage() });
  await ctx.progress(100);
  return out;
}
