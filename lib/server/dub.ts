import "server-only";
import { ensureAvailable } from "./credits";
import { creditCost } from "@/lib/billing/plans";
import { makeDeclaration, type UserDeclaration } from "@/lib/compliance";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { dubJobs, episodes, localizations, mediaAssets, series as seriesTable, translatedLines } from "@/db/schema";
import { can } from "@/lib/authz";
import { ROLE_KIND, ROLE_MIME, SOURCE_ROLES, dubStartInput, uploadInput, type DubLineLog, type SourceRole } from "@/lib/schemas/dub";
import { audit } from "./audit";
import { db as defaultDb, type DB } from "./db";
import type { Actor } from "./editor";
import { AppError } from "./errors";
import { enqueue } from "./jobs";
import { assetKey, storage as defaultStorage, type ObjectStorage } from "./storage";

const UUID = /^[0-9a-f-]{36}$/i;

async function episodeInWorkspace(database: DB, workspaceId: string, episodeId: string) {
  if (!UUID.test(episodeId)) throw new AppError("NOT_FOUND", "Episode not found");
  const [row] = await database
    .select({ id: episodes.id, number: episodes.number, series_id: episodes.series_id })
    .from(episodes)
    .innerJoin(seriesTable, eq(seriesTable.id, episodes.series_id))
    .where(and(eq(episodes.id, episodeId), eq(seriesTable.workspace_id, workspaceId)));
  if (!row) throw new AppError("NOT_FOUND", "Episode not found");
  return row;
}

async function locInWorkspace(database: DB, workspaceId: string, locId: string) {
  if (!UUID.test(locId)) throw new AppError("NOT_FOUND", "Localization not found");
  const [row] = await database
    .select({ loc: localizations })
    .from(localizations)
    .innerJoin(seriesTable, eq(seriesTable.id, localizations.series_id))
    .where(and(eq(localizations.id, locId), eq(seriesTable.workspace_id, workspaceId)));
  if (!row) throw new AppError("NOT_FOUND", "Localization not found");
  return row.loc;
}

// ---------------------------------------------------------------------------
// Source media uploads (presigned PUT to R2)
// ---------------------------------------------------------------------------

export async function createUpload(actor: Actor, episodeId: string, raw: unknown, deps: { database?: DB; storage?: ObjectStorage } = {}) {
  if (!can({ role: actor.role }, "localize")) throw new AppError("FORBIDDEN", "You can't upload dubbing media");
  const database = deps.database ?? defaultDb();
  const input = uploadInput.parse(raw);
  if (!ROLE_MIME[input.role].test(input.mime) && !(input.role === "source_timing" && input.filename.toLowerCase().endsWith(".srt")))
    throw new AppError("BAD_REQUEST", "That file type doesn't fit this slot");
  const ep = await episodeInWorkspace(database, actor.workspaceId, episodeId);
  const id = crypto.randomUUID();
  const key = assetKey(actor.workspaceId, "sources", id, input.filename.replace(/[^\w.-]+/g, "_").slice(0, 80) || "upload");
  await database.insert(mediaAssets).values({
    id,
    workspace_id: actor.workspaceId,
    series_id: ep.series_id,
    episode_id: ep.id,
    kind: ROLE_KIND[input.role],
    storage_key: key,
    mime: input.mime,
    bytes: input.bytes,
    metadata: { role: input.role, status: "uploading", filename: input.filename },
  });
  const url = await (deps.storage ?? defaultStorage()).presignPut(key, input.mime, input.bytes, 3600);
  return { asset_id: id, url };
}

/** After the PUT: check the object exists, mark it uploaded, probe audio/video in the worker. */
export async function completeUpload(actor: Actor, assetId: string, deps: { database?: DB; storage?: ObjectStorage; enqueueFn?: typeof enqueue } = {}) {
  const database = deps.database ?? defaultDb();
  if (!UUID.test(assetId)) throw new AppError("NOT_FOUND", "Upload not found");
  const [a] = await database.select().from(mediaAssets).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.workspace_id, actor.workspaceId)));
  const meta = (a?.metadata ?? {}) as { role?: SourceRole; status?: string };
  if (!a || !meta.role) throw new AppError("NOT_FOUND", "Upload not found");
  const head = await (deps.storage ?? defaultStorage()).head(a.storage_key);
  if (!head) throw new AppError("CONFLICT", "The file hasn't arrived yet");
  await database.update(mediaAssets).set({ bytes: head.bytes, metadata: { ...meta, status: "uploaded" } }).where(eq(mediaAssets.id, a.id));
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "media.uploaded", target: { type: "media_asset", id: a.id }, payload: { role: meta.role } }, database);
  if (meta.role !== "source_timing") await (deps.enqueueFn ?? enqueue)("media.probe", { workspaceId: actor.workspaceId, assetId: a.id }, { retryLimit: 1 });
  return { asset_id: a.id };
}

/** Latest uploaded asset per source role for an episode. */
export async function episodeSources(workspaceId: string, episodeId: string, database: DB = defaultDb()) {
  const rows = await database
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.workspace_id, workspaceId), eq(mediaAssets.episode_id, episodeId), sql`${mediaAssets.metadata}->>'status' = 'uploaded'`))
    .orderBy(desc(mediaAssets.created_at));
  const out: Partial<Record<SourceRole, typeof rows[number]>> = {};
  for (const r of rows) {
    const role = (r.metadata as { role?: SourceRole }).role;
    if (role && (SOURCE_ROLES as readonly string[]).includes(role) && !out[role]) out[role] = r;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Start dubbing
// ---------------------------------------------------------------------------

export interface DubJobData {
  workspaceId: string;
  userId: string;
  localizationId: string;
  episodeId: string;
  takes?: Record<string, number>;
  gapMs?: number;
  slackMs?: number;
  /** The exporter's AI-content declaration (Prompt 16), copied into each manifest. */
  declaration?: UserDeclaration | null;
}

/** Enqueue 'dub.episode' per episode (all approved-translation episodes by default). At most 2 run at once per workspace. */
export async function startDubbing(actor: Actor, locId: string, raw: unknown, deps: { database?: DB; enqueueFn?: typeof enqueue } = {}) {
  if (!can({ role: actor.role }, "localize")) throw new AppError("FORBIDDEN", "You can't start dubbing");
  const database = deps.database ?? defaultDb();
  const input = dubStartInput.parse(raw ?? {});
  if (input.declaration !== true) throw new AppError("DECLARATION_REQUIRED", "Confirm that the dub is AI-generated and will be labelled");
  const declaration = makeDeclaration(actor.userId);
  await ensureAvailable(actor.workspaceId, creditCost(6000, "dub_ai"), database);
  const loc = await locInWorkspace(database, actor.workspaceId, locId);
  let ids = input.episode_ids;
  if (!ids?.length) {
    // episodes whose every line is approved
    const rows = await database
      .select({ episode_id: translatedLines.episode_id, pending: sql<number>`count(*) filter (where ${translatedLines.status} <> 'approved')`.mapWith(Number) })
      .from(translatedLines)
      .where(eq(translatedLines.localization_id, loc.id))
      .groupBy(translatedLines.episode_id);
    ids = rows.filter((r) => r.pending === 0).map((r) => r.episode_id);
  }
  if (!ids.length) throw new AppError("CONFLICT", "No episode has all its lines approved yet");
  const send = deps.enqueueFn ?? enqueue;
  const jobIds: string[] = [];
  for (const episodeId of ids) {
    const data: DubJobData = { workspaceId: actor.workspaceId, userId: actor.userId, localizationId: loc.id, episodeId, takes: input.takes, gapMs: input.gap_ms, slackMs: input.slack_ms, declaration };
    jobIds.push(await send("dub.episode", data, { retryLimit: 1, group: { id: actor.workspaceId } }));
  }
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "dub.started", target: { type: "localization", id: loc.id }, payload: { episodes: ids.length } }, database);
  return { job_ids: jobIds, episode_ids: ids };
}

// ---------------------------------------------------------------------------
// QA
// ---------------------------------------------------------------------------

export async function qaData(workspaceId: string, locId: string, episodeId: string, deps: { database?: DB; storage?: ObjectStorage } = {}) {
  const database = deps.database ?? defaultDb();
  const loc = await locInWorkspace(database, workspaceId, locId);
  const ep = await episodeInWorkspace(database, workspaceId, episodeId);
  const [job] = await database
    .select()
    .from(dubJobs)
    .where(and(eq(dubJobs.localization_id, loc.id), eq(dubJobs.episode_id, ep.id)))
    .orderBy(desc(dubJobs.created_at))
    .limit(1);
  const assets = job
    ? await database
        .select()
        .from(mediaAssets)
        .where(and(eq(mediaAssets.workspace_id, workspaceId), sql`${mediaAssets.metadata}->>'dub_job_id' = ${job.id}`))
    : [];
  const store = deps.storage ?? defaultStorage();
  const urls: Record<string, string> = {};
  for (const a of assets) if (!a.disabled_at) urls[(a.metadata as { role: string }).role] = await store.presignGet(a.storage_key, 3600);
  const lines = await database.select().from(translatedLines).where(and(eq(translatedLines.localization_id, loc.id), eq(translatedLines.episode_id, ep.id)));
  return {
    localization: loc,
    episode: ep,
    job: job ? { id: job.id, status: job.status, cost_paise: job.cost_paise, logs: job.logs as { lines?: DubLineLog[]; warnings?: string[]; mode?: string }, finished_at: job.finished_at } : null,
    urls,
    video_duration_ms: assets.find((a) => (a.metadata as { role?: string }).role === "video")?.duration_ms ?? null,
    lines,
    sources: Object.fromEntries(Object.entries(await episodeSources(workspaceId, ep.id, database)).map(([k, v]) => [k, { id: v!.id, filename: (v!.metadata as { filename?: string }).filename, duration_ms: v!.duration_ms }])),
  };
}

export async function approveDub(actor: Actor, locId: string, episodeId: string, database: DB = defaultDb()) {
  if (!can({ role: actor.role }, "approve_translation")) throw new AppError("FORBIDDEN", "You can't approve dubs");
  const loc = await locInWorkspace(database, actor.workspaceId, locId);
  const [job] = await database
    .select()
    .from(dubJobs)
    .where(and(eq(dubJobs.localization_id, loc.id), eq(dubJobs.episode_id, episodeId), inArray(dubJobs.status, ["done", "approved"])))
    .orderBy(desc(dubJobs.created_at))
    .limit(1);
  if (!job) throw new AppError("CONFLICT", "There is no finished dub to approve");
  await database.update(dubJobs).set({ status: "approved" }).where(eq(dubJobs.id, job.id));
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "dub.approved", target: { type: "dub_job", id: job.id }, payload: { episode_id: episodeId, language: loc.target_language } }, database);
  return { id: job.id, status: "approved" };
}

/** SRT -> WebVTT for the QA player's subtitle track. */
export function srtToVtt(srt: string): string {
  return "WEBVTT\n\n" + srt.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
}
