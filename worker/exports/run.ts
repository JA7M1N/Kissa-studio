/** Job 'export.run': build the file(s), upload to object storage, record a media asset. */
import { createHash, randomUUID } from "node:crypto";
import JSZip from "jszip";
import { mediaAssets } from "@/db/schema";
import { toFountain } from "@/lib/exports/fountain";
import type { ExportData } from "@/lib/exports/types";
import { exportOptionsSchema, type ExportKind } from "@/lib/schemas/exports";
import { audit } from "@/lib/server/audit";
import { db as defaultDb, type DB } from "@/lib/server/db";
import { ensureShotLists, loadExportData } from "@/lib/server/exports";
import type { Gateway } from "@/lib/server/llm/gateway";
import { assetKey, storage as defaultStorage, type ObjectStorage } from "@/lib/server/storage";
import { chromiumPdf, renderPdf, type PdfRenderer } from "./pdf";
import { buildWorkbook } from "./xlsx";

export interface ExportJob {
  workspaceId: string;
  userId: string;
  seriesId: string;
  kind: ExportKind;
  options: unknown;
}

export interface ExportDeps {
  gateway: Pick<Gateway, "generateStructured">;
  database?: DB;
  storage?: ObjectStorage;
  pdf?: PdfRenderer;
  onProgress?: (pct: number) => Promise<void> | void;
}

const MIME: Record<ExportKind, string> = {
  pdf: "application/pdf",
  fountain: "text/plain; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  json: "application/json",
  package: "application/zip",
};
const EXT: Record<ExportKind, string> = { pdf: "pdf", fountain: "fountain", xlsx: "xlsx", json: "json", package: "zip" };
const ASSET_KIND: Record<ExportKind, "pdf" | "fountain" | "xlsx" | "other" | "zip"> = { pdf: "pdf", fountain: "fountain", xlsx: "xlsx", json: "other", package: "zip" };

/** JSON for AI-video tools and platforms. */
export function exportJson(data: ExportData) {
  return {
    format: "kissa.series.v1",
    ai_assisted: true,
    series: data.series,
    bible: data.bible,
    exported_at: data.exported_at,
    episodes: data.episodes.map((e) => ({
      number: e.number,
      title: e.title,
      version_no: e.version_no,
      ai_share_pct: e.ai_share_pct,
      est_total_ms: e.est_total_ms,
      beat: e.beat,
      blocks: e.blocks,
      shot_list: e.shots,
    })),
  };
}

export function manifest(data: ExportData, exportedBy: string) {
  return {
    series_id: data.series.id,
    versions: data.episodes.map((e) => ({ episode: e.number, version_id: e.version_id, version_no: e.version_no })),
    exported_by: exportedBy,
    exported_at: data.exported_at,
    ai_assisted: true,
    ai_disclosure: data.ai_disclosure,
    ai_share_by_episode: Object.fromEntries(data.episodes.map((e) => [String(e.number), e.ai_share_pct])),
  };
}

function baseName(data: ExportData) {
  const eps = data.episodes;
  const range = eps.length === 1 ? `ep${eps[0].number}` : `ep${eps[0].number}-${eps.at(-1)!.number}`;
  return `${data.series.title.slice(0, 50)}_${range}`;
}

export async function runExport(job: ExportJob, deps: ExportDeps) {
  const database = deps.database ?? defaultDb();
  const store = deps.storage ?? defaultStorage();
  const pdf = deps.pdf ?? chromiumPdf;
  const opts = exportOptionsSchema.parse(job.options ?? {});
  const data = await loadExportData(job.workspaceId, job.seriesId, job.userId, opts, database);
  await deps.onProgress?.(10);
  const wantShots = opts.shot_list && (job.kind === "xlsx" || job.kind === "json" || job.kind === "package");
  if (wantShots) {
    let done = 0;
    await ensureShotLists(data, job, { gateway: deps.gateway, database, onEach: () => deps.onProgress?.(10 + (++done / data.episodes.length) * 50) });
  }
  await deps.onProgress?.(60);

  const name = baseName(data);
  let body: Buffer;
  switch (job.kind) {
    case "pdf":
      body = await renderPdf(data, pdf);
      break;
    case "fountain":
      body = Buffer.from(toFountain(data), "utf8");
      break;
    case "xlsx":
      body = await buildWorkbook(data);
      break;
    case "json":
      body = Buffer.from(JSON.stringify(exportJson(data), null, 2), "utf8");
      break;
    case "package": {
      const zip = new JSZip();
      zip.file(`${name}.pdf`, await renderPdf(data, pdf));
      zip.file(`${name}.fountain`, toFountain(data));
      zip.file(`${name}.xlsx`, await buildWorkbook(data));
      zip.file(`${name}.json`, JSON.stringify(exportJson(data), null, 2));
      zip.file("manifest.json", JSON.stringify(manifest(data, job.userId), null, 2));
      body = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
      break;
    }
  }
  await deps.onProgress?.(90);

  const assetId = randomUUID();
  const filename = `${name}.${EXT[job.kind]}`;
  const key = assetKey(job.workspaceId, "exports", assetId, filename);
  await store.put(key, body, MIME[job.kind]);
  const [asset] = await database
    .insert(mediaAssets)
    .values({
      id: assetId,
      workspace_id: job.workspaceId,
      series_id: job.seriesId,
      episode_id: data.episodes.length === 1 ? data.episodes[0].id : null,
      kind: ASSET_KIND[job.kind],
      storage_key: key,
      mime: MIME[job.kind],
      bytes: body.length,
      checksum_sha256: createHash("sha256").update(body).digest("hex"),
      language: data.series.language,
      metadata: {
        ai_assisted: true,
        export_kind: job.kind,
        filename,
        options: opts,
        episodes: data.episodes.map((e) => e.number),
        versions: data.episodes.map((e) => e.version_id),
      },
    })
    .returning();
  await audit(
    { workspaceId: job.workspaceId, actorId: job.userId, action: `export.${job.kind}`, target: { type: "media_asset", id: asset.id }, payload: { series_id: job.seriesId, episodes: data.episodes.length, bytes: body.length } },
    database,
  );
  await deps.onProgress?.(100);
  return { asset_id: asset.id, filename, bytes: body.length };
}
