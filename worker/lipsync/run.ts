/**
 * Lip-sync jobs. 'lipsync.segments': cut each segment (video + dubbed audio), upload, submit
 * to sync.so. 'lipsync.poll': fallback when webhooks don't arrive. 'lipsync.splice': download
 * results, conform them to the exact frame count and splice them into the dubbed episode.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { lipsyncJobs, mediaAssets } from "@/db/schema";
import { TERMINAL, type SegmentState } from "@/lib/lipsync/segments";
import type { UserDeclaration } from "@/lib/compliance";
import { audit } from "@/lib/server/audit";
import * as defaultCredits from "@/lib/server/credits";
import { db as defaultDb, type DB } from "@/lib/server/db";
import { AppError } from "@/lib/server/errors";
import { enqueue as defaultEnqueue } from "@/lib/server/jobs";
import { lipsyncPricing, recordGeneration, spliceDedupeKey } from "@/lib/server/lipsync";
import type { LipsyncProvider } from "@/lib/server/lipsync/sync";
import { assetKey, storage as defaultStorage, type ObjectStorage } from "@/lib/server/storage";
import { finalizeMedia, recordManifest } from "../lib/finalize";
import {
  concatArgs,
  conformArgs,
  cutAudioArgs,
  ffmpeg as defaultFfmpeg,
  frameOf,
  muxArgs,
  pieceArgs,
  probe as defaultProbe,
  videoGeom,
} from "../lib/ffmpeg";

export interface CreditsApi {
  reserve(c: defaultCredits.CreditCharge, database?: DB): Promise<{ reservation: string }>;
  commit(reservation: string, ms: number, database?: DB): Promise<unknown>;
  release(reservation: string, database?: DB): Promise<unknown>;
}

export interface LipsyncDeps {
  provider: LipsyncProvider;
  database?: DB;
  storage?: ObjectStorage;
  ffmpeg?: (args: string[], timeoutMs?: number) => Promise<unknown>;
  probe?: typeof defaultProbe;
  credits?: CreditsApi;
  enqueueFn?: typeof defaultEnqueue;
  fetchFn?: typeof fetch;
  webhookUrl?: string;
  usdInr?: number;
  finalize?: typeof finalizeMedia;
}

type Logs = {
  model: string;
  dub_job_id: string;
  source_asset_id: string;
  mix_asset_id?: string;
  voice_ids?: string[];
  declaration?: UserDeclaration;
  rejected?: number[];
  reservation?: string;
  error?: string;
  poll_attempts?: number;
  estimate?: { vendor_paise: number };
};

async function findMix(database: DB, workspaceId: string, logs: Logs) {
  if (logs.mix_asset_id) {
    const [a] = await database
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, logs.mix_asset_id));
    if (a) return a;
  }
  return (
    await database.select().from(mediaAssets).where(eq(mediaAssets.workspace_id, workspaceId))
  ).find(
    (a) =>
      (a.metadata as { dub_job_id?: string }).dub_job_id === logs.dub_job_id &&
      (a.metadata as { role?: string }).role === "mix",
  );
}

async function load(database: DB, id: string) {
  const [row] = await database.select().from(lipsyncJobs).where(eq(lipsyncJobs.id, id));
  if (!row) throw new AppError("NOT_FOUND", "Lip-sync job not found");
  return { row, segs: row.segments as SegmentState[], logs: row.logs as Logs };
}

export async function submitSegments(
  data: { lipsyncJobId: string; userId: string },
  deps: LipsyncDeps,
) {
  const database = deps.database ?? defaultDb();
  const store = deps.storage ?? defaultStorage();
  const ff = deps.ffmpeg ?? defaultFfmpeg;
  const credits = deps.credits ?? defaultCredits;
  const { row, segs, logs } = await load(database, data.lipsyncJobId);
  const totalMs = segs.reduce((a, s) => a + s.end_ms - s.start_ms, 0);
  const { reservation } = await credits.reserve(
    {
      workspaceId: row.workspace_id,
      ms: totalMs,
      reason: "lipsync",
      ref: `lipsync:${row.id}`,
    },
    database,
  );
  await database
    .update(lipsyncJobs)
    .set({ status: "submitting", started_at: new Date(), logs: { ...logs, reservation } })
    .where(eq(lipsyncJobs.id, row.id));
  const dir = await mkdtemp(path.join(tmpdir(), "kissa-ls-"));
  try {
    const [src] = await database
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, logs.source_asset_id));
    const mixAsset = await findMix(database, row.workspace_id, logs);
    if (!src || !mixAsset) throw new AppError("CONFLICT", "The dubbed video is gone");
    const video = path.join(dir, "src.mp4");
    const mix = path.join(dir, "mix.wav");
    await writeFile(video, await store.get(src.storage_key));
    await writeFile(mix, await store.get(mixAsset.storage_key));
    const g = videoGeom(await (deps.probe ?? defaultProbe)(video));
    for (const s of segs) {
      const a = frameOf(s.start_ms, g.fps);
      const b = frameOf(s.end_ms, g.fps);
      const vOut = path.join(dir, `seg-${s.index}.mp4`);
      const aOut = path.join(dir, `seg-${s.index}.wav`);
      await ff(pieceArgs(video, vOut, a, b, g), 300_000);
      await ff(cutAudioArgs(mix, aOut, (a / g.fps) * 1000, (b / g.fps) * 1000));
      const base = `ws/${row.workspace_id}/lipsync/${row.id}/seg-${s.index}`;
      await store.put(`${base}.mp4`, await readFile(vOut), "video/mp4");
      await store.put(`${base}.wav`, await readFile(aOut), "audio/wav");
      const gen = await deps.provider.submit({
        videoUrl: await store.presignGet(`${base}.mp4`, 6 * 3600),
        audioUrl: await store.presignGet(`${base}.wav`, 6 * 3600),
        model: logs.model,
        webhookUrl: deps.webhookUrl,
        idempotencyKey: `${row.id}-${s.index}`,
        outputFileName: `kissa_${row.id}_${s.index}`,
      });
      s.status = "submitted";
      s.provider_job_id = gen.id;
      s.cut_key = base;
      s.frames = b - a;
    }
    await database
      .update(lipsyncJobs)
      .set({
        status: "processing",
        segments: segs,
        provider_job_id: segs[0]?.provider_job_id ?? null,
      })
      .where(eq(lipsyncJobs.id, row.id));
    await (deps.enqueueFn ?? defaultEnqueue)(
      "lipsync.poll",
      { lipsyncJobId: row.id, attempt: 0 },
      { startAfter: 60, retryLimit: 2 },
    );
    return { submitted: segs.length };
  } catch (err) {
    await credits.release(reservation, database);
    await database
      .update(lipsyncJobs)
      .set({
        status: "failed",
        segments: segs,
        finished_at: new Date(),
        logs: { ...logs, reservation, error: String(err).slice(0, 500) },
      })
      .where(eq(lipsyncJobs.id, row.id));
    throw err;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const POLL_MAX = 12; // ~2 hours with backoff

/** Fallback for missed webhooks: check every non-terminal segment, then splice or poll again. */
export async function pollSegments(
  data: { lipsyncJobId: string; attempt: number },
  deps: LipsyncDeps,
) {
  const database = deps.database ?? defaultDb();
  const { row, segs } = await load(database, data.lipsyncJobId);
  if (!["processing"].includes(row.status)) return { skipped: row.status };
  let all = segs.every((s) => TERMINAL.includes(s.status));
  for (const s of segs.filter((x) => !TERMINAL.includes(x.status) && x.provider_job_id)) {
    const r = await recordGeneration(await deps.provider.get(s.provider_job_id!), database);
    if (r.found) all = r.allTerminal;
  }
  const send = deps.enqueueFn ?? defaultEnqueue;
  if (all) {
    const { logs } = await load(database, row.id);
    await send(
      "lipsync.splice",
      { lipsyncJobId: row.id },
      { dedupeKey: spliceDedupeKey(row.id, logs.rejected ?? []), retryLimit: 1 },
    );
    return { done: true };
  }
  if (data.attempt + 1 >= POLL_MAX) {
    const fresh = (await load(database, row.id)).segs.map((s) =>
      TERMINAL.includes(s.status)
        ? s
        : { ...s, status: "failed" as const, error: "Timed out waiting for sync.so" },
    );
    await database.update(lipsyncJobs).set({ segments: fresh }).where(eq(lipsyncJobs.id, row.id));
    await send(
      "lipsync.splice",
      { lipsyncJobId: row.id },
      {
        dedupeKey: spliceDedupeKey(row.id, (await load(database, row.id)).logs.rejected ?? []),
        retryLimit: 1,
      },
    );
    return { done: true, timed_out: true };
  }
  await send(
    "lipsync.poll",
    { lipsyncJobId: row.id, attempt: data.attempt + 1 },
    { startAfter: Math.min(900, 60 * 2 ** data.attempt), retryLimit: 2 },
  );
  return { done: false };
}

/** Splice completed (not rejected) segments into the dubbed episode; duration unchanged. */
export async function spliceSegments(data: { lipsyncJobId: string }, deps: LipsyncDeps) {
  const database = deps.database ?? defaultDb();
  const store = deps.storage ?? defaultStorage();
  const ff = deps.ffmpeg ?? defaultFfmpeg;
  const credits = deps.credits ?? defaultCredits;
  const { row, segs, logs } = await load(database, data.lipsyncJobId);
  const rejected = new Set(logs.rejected ?? []);
  const dir = await mkdtemp(path.join(tmpdir(), "kissa-splice-"));
  try {
    const [src] = await database
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, logs.source_asset_id));
    if (!src) throw new AppError("CONFLICT", "The dubbed video is gone");
    const video = path.join(dir, "src.mp4");
    await writeFile(video, await store.get(src.storage_key));
    const p = await (deps.probe ?? defaultProbe)(video);
    const g = videoGeom(p);
    const totalFrames =
      p.streams.find((x) => x.type === "video")?.frames ?? frameOf(p.duration_ms, g.fps);
    // Fetch vendor results once into our storage.
    for (const s of segs) {
      if (s.status === "completed" && !s.result_key && s.output_url) {
        const res = await (deps.fetchFn ?? fetch)(s.output_url);
        if (!res.ok) {
          s.status = "failed";
          s.error = `Download failed (${res.status})`;
          continue;
        }
        s.result_key = `ws/${row.workspace_id}/lipsync/${row.id}/result-${s.index}.mp4`;
        await store.put(s.result_key, Buffer.from(await res.arrayBuffer()), "video/mp4");
      }
    }
    const use = segs
      .filter((s) => s.status === "completed" && s.result_key && !rejected.has(s.index))
      .sort((a, b) => a.start_ms - b.start_ms);
    // Pieces: source gaps + conformed results, all the same codec params.
    const pieces: string[] = [];
    let cursor = 0;
    for (const s of use) {
      const a = frameOf(s.start_ms, g.fps);
      const b = frameOf(s.end_ms, g.fps);
      if (a > cursor) {
        const gap = path.join(dir, `gap-${pieces.length}.mp4`);
        await ff(pieceArgs(video, gap, cursor, a, g), 300_000);
        pieces.push(gap);
      }
      const raw = path.join(dir, `res-${s.index}.mp4`);
      await writeFile(raw, await store.get(s.result_key!));
      const fit = path.join(dir, `fit-${s.index}.mp4`);
      await ff(conformArgs(raw, fit, b - a, g), 300_000);
      pieces.push(fit);
      cursor = b;
    }
    if (cursor < totalFrames) {
      const tail = path.join(dir, `gap-${pieces.length}.mp4`);
      await ff(pieceArgs(video, tail, cursor, totalFrames, g), 300_000);
      pieces.push(tail);
    }
    const list = path.join(dir, "list.txt");
    await writeFile(list, pieces.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"));
    const silent = path.join(dir, "joined.mp4");
    await ff(concatArgs(list, silent), 300_000);
    // Audio: the full dub mix, unchanged.
    const audio = path.join(dir, "mix.wav");
    const mixAsset = await findMix(database, row.workspace_id, logs);
    if (!mixAsset) throw new AppError("CONFLICT", "The dub mix is gone");
    await writeFile(audio, await store.get(mixAsset.storage_key));
    const out = path.join(dir, "out.mp4");
    await ff(muxArgs(silent, audio, out), 300_000);
    const fin = use.length
      ? await (deps.finalize ?? finalizeMedia)(
          {
            file: out,
            kind: "video",
            workspaceId: row.workspace_id,
            seriesId: mixAsset.series_id ?? src.series_id ?? "",
            language: mixAsset.language ?? src.language ?? "",
            voiceIds: logs.voice_ids ?? [],
            components: ["dub", "lipsync"],
            models: [`lipsync:${logs.model}`],
            declaration: logs.declaration ?? null,
          },
          { database, ffmpeg: ff, probe: deps.probe ?? defaultProbe },
        )
      : null;

    const succeededFrames = use.reduce((a, s) => a + (s.frames ?? 0), 0);
    const pricing = lipsyncPricing();
    const rate = pricing.models.find((m) => m.model === logs.model)?.per_frame_usd ?? 0;
    const billedFrames = segs
      .filter((s) => s.status === "completed")
      .reduce((a, s) => a + (s.frames ?? 0), 0);
    const cost = Math.ceil(billedFrames * rate * (deps.usdInr ?? 88) * 100);
    let outputId: string | null = null;
    if (use.length) {
      const body = await readFile(out);
      outputId = randomUUID();
      const key = assetKey(
        row.workspace_id,
        "lipsync",
        outputId,
        `episode_lipsync_${mixAsset.language ?? ""}.mp4`,
      );
      await store.put(key, body, "video/mp4");
      await database.insert(mediaAssets).values({
        id: outputId,
        workspace_id: row.workspace_id,
        series_id: mixAsset.series_id ?? src.series_id,
        episode_id: row.episode_id,
        kind: "video",
        storage_key: key,
        mime: "video/mp4",
        bytes: body.length,
        duration_ms: (await (deps.probe ?? defaultProbe)(out)).duration_ms,
        checksum_sha256: createHash("sha256").update(body).digest("hex"),
        language: mixAsset.language ?? src.language,
        metadata: {
          role: "lipsync_video",
          lipsync_job_id: row.id,
          dub_job_id: logs.dub_job_id,
          ai_generated: true,
          ai_components: { dub: true, lipsync: true },
          voice_ids: (src.metadata as { voice_ids?: string[] }).voice_ids ?? [],
          segments: use.map((s) => ({ start_ms: s.start_ms, end_ms: s.end_ms })),
          fps: g.fps,
        },
      });
      if (fin) await recordManifest(database, outputId, fin);
    }
    // Credits: charge only what was lip-synced and kept; release the rest.
    if (logs.reservation) {
      if (succeededFrames > 0)
        await credits.commit(
          logs.reservation,
          Math.round((succeededFrames / g.fps) * 1000),
          database,
        );
      else await credits.release(logs.reservation, database);
    }
    const status = use.length ? "done" : "failed";
    await database
      .update(lipsyncJobs)
      .set({
        status,
        segments: segs,
        cost_paise: cost,
        output_asset_id: outputId,
        finished_at: new Date(),
        logs: { ...logs, ...(use.length ? {} : { error: "No segment was lip-synced" }) },
      })
      .where(eq(lipsyncJobs.id, row.id));
    await audit(
      {
        workspaceId: row.workspace_id,
        actorId: null,
        action: `lipsync.${status}`,
        target: { type: "lipsync_job", id: row.id },
        payload: { segments: use.length, cost_paise: cost },
      },
      database,
    );
    return { status, output_asset_id: outputId, cost_paise: cost, spliced: use.length };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
