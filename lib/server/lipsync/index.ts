import "server-only";
import { assertFeature } from "../billing/entitlements";
import { readFileSync } from "node:fs";
import path from "node:path";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  dubJobs,
  episodes,
  lipsyncJobs,
  localizations,
  mediaAssets,
  scriptVersions,
  series as seriesTable,
  workspaces,
} from "@/db/schema";
import { can } from "@/lib/authz";
import { makeDeclaration } from "@/lib/compliance";
import { hasFlag } from "@/lib/flags";
import {
  estimateLipsync,
  lipsyncStartInput,
  suggestCloseUps,
  validateSegments,
  TERMINAL,
  type LipsyncPricing,
  type SegmentState,
} from "@/lib/lipsync/segments";
import type { DubLineLog } from "@/lib/schemas/dub";
import { shotListSchema } from "@/lib/schemas/exports";
import { audit } from "../audit";
import { db as defaultDb, type DB } from "../db";
import type { Actor } from "../editor";
import { env } from "../env";
import { AppError } from "../errors";
import { enqueue } from "../jobs";
import { episodeSources } from "../dub";
import { storage as defaultStorage, type ObjectStorage } from "../storage";
import { syncTerminal, verifySyncSignature, type SyncGeneration } from "./sync";

const UUID = /^[0-9a-f-]{36}$/i;

export function lipsyncPricing(
  file = path.join(process.cwd(), "config", "lipsync-pricing.json"),
): LipsyncPricing {
  return JSON.parse(readFileSync(file, "utf8")) as LipsyncPricing;
}

/** The latest finished dub of an episode that has a video, with its mix. */
export async function dubbedVideo(
  database: DB,
  workspaceId: string,
  locId: string,
  episodeId: string,
) {
  if (!UUID.test(locId) || !UUID.test(episodeId)) throw new AppError("NOT_FOUND", "Not found");
  const [loc] = await database
    .select({ loc: localizations })
    .from(localizations)
    .innerJoin(seriesTable, eq(seriesTable.id, localizations.series_id))
    .where(and(eq(localizations.id, locId), eq(seriesTable.workspace_id, workspaceId)));
  if (!loc) throw new AppError("NOT_FOUND", "Localization not found");
  const [job] = await database
    .select()
    .from(dubJobs)
    .where(
      and(
        eq(dubJobs.localization_id, locId),
        eq(dubJobs.episode_id, episodeId),
        inArray(dubJobs.status, ["done", "approved"]),
      ),
    )
    .orderBy(desc(dubJobs.created_at))
    .limit(1);
  if (!job) throw new AppError("CONFLICT", "Dub this episode with a video first");
  const assets = await database
    .select()
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.workspace_id, workspaceId),
        sql`${mediaAssets.metadata}->>'dub_job_id' = ${job.id}`,
      ),
    );
  const video = assets.find((a) => (a.metadata as { role?: string }).role === "video");
  const mix = assets.find((a) => (a.metadata as { role?: string }).role === "mix");
  if (!video || !mix)
    throw new AppError("CONFLICT", "Lip-sync needs a dub made from an uploaded video");
  // Cut from the clean upload (no burned-in label); the dub video is the fallback.
  const source = (await episodeSources(workspaceId, episodeId, database)).source_video ?? video;
  return { loc: loc.loc, dub: job, video, mix, source };
}

async function assertEnabled(database: DB, workspaceId: string) {
  const [ws] = await database
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!hasFlag(ws?.settings, "lipsync_beta"))
    throw new AppError("FORBIDDEN", "Lip-sync is not enabled for this workspace");
}

export async function estimateFor(
  raw: unknown,
  durationMs: number,
  fps = 25,
  pricing = lipsyncPricing(),
  usdInr = env().USD_INR_RATE,
) {
  const input = lipsyncStartInput.parse(raw);
  const problem = validateSegments(input.segments, durationMs);
  if (problem) throw new AppError("BAD_REQUEST", problem);
  return {
    model: input.model,
    ...estimateLipsync(input.segments, input.model, fps, pricing, usdInr),
  };
}

/** Close-up suggestions from the cached shot list (Prompt 11) and the dub's line timings. */
export async function suggestSegments(
  workspaceId: string,
  locId: string,
  episodeId: string,
  database: DB = defaultDb(),
) {
  const { dub, video } = await dubbedVideo(database, workspaceId, locId, episodeId);
  const [v] = await database
    .select({ metadata: scriptVersions.metadata })
    .from(episodes)
    .innerJoin(scriptVersions, eq(scriptVersions.id, episodes.current_version_id))
    .where(eq(episodes.id, episodeId));
  const shots = shotListSchema.safeParse((v?.metadata as { shotlist?: unknown })?.shotlist);
  if (!shots.success)
    return {
      segments: [],
      note: "No shot list yet: export with “Generate shot lists” first, or mark close-ups by hand.",
    };
  const lines = ((dub.logs as { lines?: DubLineLog[] }).lines ?? []).map((l) => ({
    block_id: l.block_id,
    start_ms: l.start_ms,
    end_ms: l.end_ms,
  }));
  return { segments: suggestCloseUps(shots.data.shots, lines, video.duration_ms ?? 0), note: null };
}

export async function startLipsync(
  actor: Actor,
  locId: string,
  episodeId: string,
  raw: unknown,
  deps: {
    database?: DB;
    enqueueFn?: typeof enqueue;
    pricing?: LipsyncPricing;
    usdInr?: number;
    syncConfigured?: boolean;
  } = {},
) {
  if (!can({ role: actor.role }, "localize"))
    throw new AppError("FORBIDDEN", "You can't start lip-sync");
  const database = deps.database ?? defaultDb();
  await assertEnabled(database, actor.workspaceId);
  await assertFeature(actor.workspaceId, "lipsync", database);
  if (!(deps.syncConfigured ?? Boolean(env().SYNC_API_KEY)))
    throw new AppError("CONFLICT", "Lip-sync isn't configured (SYNC_API_KEY)");
  const { loc, dub, video, mix, source } = await dubbedVideo(
    database,
    actor.workspaceId,
    locId,
    episodeId,
  );
  const input = lipsyncStartInput.parse(raw);
  if (input.declaration !== true)
    throw new AppError(
      "DECLARATION_REQUIRED",
      "Confirm that the lip-synced video is AI-generated and will be labelled",
    );
  const fps = ((video.metadata as { fps?: number }).fps as number | undefined) ?? 25;
  const estimate = await estimateFor(
    input,
    video.duration_ms ?? 0,
    fps,
    deps.pricing ?? lipsyncPricing(),
    deps.usdInr ?? env().USD_INR_RATE,
  );
  const segments: SegmentState[] = [...input.segments]
    .sort((a, b) => a.start_ms - b.start_ms)
    .map((s, index) => ({ ...s, index, status: "pending" }));
  const [row] = await database
    .insert(lipsyncJobs)
    .values({
      workspace_id: actor.workspaceId,
      episode_id: episodeId,
      localization_id: loc.id,
      status: "queued",
      segments,
      logs: {
        model: input.model,
        estimate,
        dub_job_id: dub.id,
        source_asset_id: source.id,
        mix_asset_id: mix.id,
        voice_ids: (video.metadata as { voice_ids?: string[] }).voice_ids ?? [],
        declaration: makeDeclaration(actor.userId),
        rejected: [],
      },
    })
    .returning();
  const jobId = await (deps.enqueueFn ?? enqueue)(
    "lipsync.segments",
    { lipsyncJobId: row.id, userId: actor.userId },
    { retryLimit: 0 },
  );
  await audit(
    {
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      action: "lipsync.started",
      target: { type: "lipsync_job", id: row.id },
      payload: {
        model: input.model,
        seconds: estimate.seconds,
        estimate_paise: estimate.vendor_paise,
      },
    },
    database,
  );
  return { id: row.id, job_id: jobId, estimate };
}

/**
 * A generation reached us (webhook or poll). Idempotent: terminal segments never change.
 * Returns whether anything changed and whether every segment is now terminal.
 */
export async function recordGeneration(gen: SyncGeneration, database: DB = defaultDb()) {
  return database.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(lipsyncJobs)
      .where(
        sql`${lipsyncJobs.segments} @> ${JSON.stringify([{ provider_job_id: gen.id }])}::jsonb`,
      )
      .for("update");
    if (!row) return { found: false as const };
    const segs = row.segments as SegmentState[];
    const seg = segs.find((s) => s.provider_job_id === gen.id)!;
    const terminal = syncTerminal(gen.status);
    let changed = false;
    if (terminal && !TERMINAL.includes(seg.status)) {
      seg.status = terminal;
      seg.output_url = gen.outputUrl ?? null;
      seg.error = gen.error ?? gen.errorCode ?? null;
      changed = true;
      await tx.update(lipsyncJobs).set({ segments: segs }).where(eq(lipsyncJobs.id, row.id));
    }
    return {
      found: true as const,
      lipsyncJobId: row.id,
      workspaceId: row.workspace_id,
      changed,
      allTerminal: segs.every((s) => TERMINAL.includes(s.status)),
    };
  });
}

export function spliceDedupeKey(id: string, rejected: number[]) {
  return `lipsync-splice:${id}:${[...rejected].sort((a, b) => a - b).join(".")}`;
}

/** Restore the original (dubbed, not lip-synced) cut for one segment and re-splice. */
export async function rejectSegment(
  actor: Actor,
  lipsyncJobId: string,
  index: number,
  deps: { database?: DB; enqueueFn?: typeof enqueue } = {},
) {
  if (!can({ role: actor.role }, "localize"))
    throw new AppError("FORBIDDEN", "You can't change lip-sync");
  const database = deps.database ?? defaultDb();
  if (!UUID.test(lipsyncJobId)) throw new AppError("NOT_FOUND", "Lip-sync job not found");
  const [row] = await database
    .select()
    .from(lipsyncJobs)
    .where(and(eq(lipsyncJobs.id, lipsyncJobId), eq(lipsyncJobs.workspace_id, actor.workspaceId)));
  if (!row) throw new AppError("NOT_FOUND", "Lip-sync job not found");
  const segs = row.segments as SegmentState[];
  if (!segs.some((s) => s.index === index)) throw new AppError("NOT_FOUND", "Segment not found");
  const logs = row.logs as { rejected?: number[] };
  const rejected = [...new Set([...(logs.rejected ?? []), index])];
  await database
    .update(lipsyncJobs)
    .set({ logs: { ...logs, rejected } })
    .where(eq(lipsyncJobs.id, row.id));
  await (deps.enqueueFn ?? enqueue)(
    "lipsync.splice",
    { lipsyncJobId: row.id, userId: actor.userId },
    { dedupeKey: spliceDedupeKey(row.id, rejected), retryLimit: 1 },
  );
  await audit(
    {
      workspaceId: actor.workspaceId,
      actorId: actor.userId,
      action: "lipsync.segment_rejected",
      target: { type: "lipsync_job", id: row.id },
      payload: { index },
    },
    database,
  );
  return { rejected };
}

export async function lipsyncState(
  workspaceId: string,
  locId: string,
  episodeId: string,
  deps: { database?: DB; storage?: ObjectStorage } = {},
) {
  const database = deps.database ?? defaultDb();
  const [row] = await database
    .select()
    .from(lipsyncJobs)
    .where(
      and(
        eq(lipsyncJobs.workspace_id, workspaceId),
        eq(lipsyncJobs.localization_id, locId),
        eq(lipsyncJobs.episode_id, episodeId),
      ),
    )
    .orderBy(desc(lipsyncJobs.created_at))
    .limit(1);
  if (!row) return null;
  let url: string | null = null;
  if (row.output_asset_id) {
    const [a] = await database
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, row.output_asset_id));
    if (a && !a.disabled_at) url = await (deps.storage ?? defaultStorage()).presignGet(a.storage_key, 3600);
  }
  return {
    id: row.id,
    status: row.status,
    cost_paise: row.cost_paise,
    segments: row.segments as SegmentState[],
    logs: row.logs as Record<string, unknown>,
    url,
  };
}

const seenDeliveries = new Map<string, number>();

/**
 * sync.so webhook. Verifies the signature (required whenever a secret is set; refused in
 * production without one), records the generation idempotently and, once every segment is
 * terminal, enqueues the splice once (dedupe key). Redelivery is harmless.
 */
export async function handleSyncWebhook(
  rawBody: string,
  headers: Headers,
  deps: {
    database?: DB;
    enqueueFn?: typeof enqueue;
    secret?: string | null;
    production?: boolean;
    now?: number;
  } = {},
) {
  const e = deps.secret === undefined || deps.production === undefined ? env() : null;
  const secret = deps.secret === undefined ? (e!.SYNC_WEBHOOK_SECRET ?? null) : deps.secret;
  const production = deps.production ?? e!.NODE_ENV === "production";
  if (!secret && production) throw new AppError("FORBIDDEN", "Webhook secret is not configured");
  if (secret && !verifySyncSignature(headers.get("sync-signature"), rawBody, secret, deps.now))
    throw new AppError("UNAUTHENTICATED", "Bad signature");
  const delivery = headers.get("sync-delivery-id");
  if (delivery && seenDeliveries.has(delivery)) return { duplicate: true };
  let body: { data?: SyncGeneration; result?: SyncGeneration } & Partial<SyncGeneration>;
  try {
    body = JSON.parse(rawBody);
  } catch {
    throw new AppError("BAD_REQUEST", "Invalid JSON");
  }
  const gen = (body.result ?? body.data ?? body) as SyncGeneration;
  if (!gen?.id || !gen.status) throw new AppError("BAD_REQUEST", "Missing generation");
  const database = deps.database ?? defaultDb();
  const r = await recordGeneration(gen, database);
  if (delivery) {
    seenDeliveries.set(delivery, Date.now());
    if (seenDeliveries.size > 5000) seenDeliveries.delete(seenDeliveries.keys().next().value!);
  }
  if (!r.found) return { ignored: true };
  if (r.allTerminal) {
    const [row] = await database
      .select({ logs: lipsyncJobs.logs, status: lipsyncJobs.status })
      .from(lipsyncJobs)
      .where(eq(lipsyncJobs.id, r.lipsyncJobId));
    if (row?.status === "processing") {
      await (deps.enqueueFn ?? enqueue)(
        "lipsync.splice",
        { lipsyncJobId: r.lipsyncJobId },
        {
          dedupeKey: spliceDedupeKey(
            r.lipsyncJobId,
            (row.logs as { rejected?: number[] }).rejected ?? [],
          ),
          retryLimit: 1,
        },
      );
    }
  }
  return { ok: true, changed: r.changed };
}
