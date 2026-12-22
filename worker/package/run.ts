/**
 * Job 'loc.package': the delivery ZIP for one language. MP4s (lip-synced when available),
 * stems, SRTs, a provenance JSON per file, manifest.json and consent_summary.pdf (consent
 * records used, without anyone's contact details). Only labelled, non-disabled media goes in.
 */
import { createHash, randomUUID } from "node:crypto";
import JSZip from "jszip";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { complianceManifests, consentRecords, dubJobs, episodes, lipsyncJobs, localizations, mediaAssets, series as seriesTable } from "@/db/schema";
import type { UserDeclaration } from "@/lib/compliance";
import { audit } from "@/lib/server/audit";
import { db as defaultDb, type DB } from "@/lib/server/db";
import { AppError } from "@/lib/server/errors";
import { assetKey, storage as defaultStorage, type ObjectStorage } from "@/lib/server/storage";
import { chromiumPdf, type PdfRenderer } from "../exports/pdf";

export interface PackageJob {
  workspaceId: string;
  userId: string;
  localizationId: string;
  declaration: UserDeclaration;
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function consentSummaryHtml(title: string, language: string, rows: (typeof consentRecords.$inferSelect)[], generatedAt: Date) {
  const body = rows.length
    ? rows
        .map((c) => {
          const scope = (c.scope ?? {}) as { languages?: string[]; uses?: string[]; projects?: unknown };
          return `<tr><td>${esc(c.subject_name)}</td><td>${esc(c.type)}</td><td>${esc((scope.uses ?? []).join(", "))}</td><td>${esc((scope.languages ?? []).join(", ") || "all")}</td><td>${esc(c.signed_at.toISOString().slice(0, 10))}</td><td>${esc(c.expires_at?.toISOString().slice(0, 10) ?? "none")}</td><td>${c.revoked_at ? "REVOKED" : "valid"}</td><td style="font-family:monospace;font-size:8pt">${esc(c.id)}</td></tr>`;
        })
        .join("")
    : `<tr><td colspan="8">No cloned voices or likenesses were used. Library voices only.</td></tr>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{font-family:"Noto Sans","Noto Sans Devanagari",sans-serif;font-size:10pt;margin:24px}
h1{font-size:16pt}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:4px 6px;text-align:left;vertical-align:top}
.note{color:#555;font-size:9pt}</style></head><body>
<h1>Consent summary</h1><p>${esc(title)}, language ${esc(language)}. Generated ${esc(generatedAt.toISOString())}.</p>
<table><thead><tr><th>Subject</th><th>Type</th><th>Uses</th><th>Languages</th><th>Signed</th><th>Expires</th><th>Status</th><th>Record id</th></tr></thead><tbody>${body}</tbody></table>
<p class="note">Contact details are deliberately left out. The signed documents stay in the producer's Kissa Studio workspace.</p>
</body></html>`;
}

export async function buildDeliveryPackage(job: PackageJob, deps: { database?: DB; storage?: ObjectStorage; pdf?: PdfRenderer; onProgress?: (p: number) => unknown } = {}) {
  const database = deps.database ?? defaultDb();
  const store = deps.storage ?? defaultStorage();
  const [loc] = await database
    .select({ loc: localizations, title: seriesTable.title, seriesId: seriesTable.id })
    .from(localizations)
    .innerJoin(seriesTable, eq(seriesTable.id, localizations.series_id))
    .where(and(eq(localizations.id, job.localizationId), eq(seriesTable.workspace_id, job.workspaceId)));
  if (!loc) throw new AppError("NOT_FOUND", "Localization not found");
  const lang = loc.loc.target_language;
  const eps = await database.select({ id: episodes.id, number: episodes.number }).from(episodes).where(eq(episodes.series_id, loc.seriesId)).orderBy(asc(episodes.number));
  const zip = new JSZip();
  const files: { path: string; sha256: string | null; manifest_id: string | null; ai_components: unknown; label_applied: boolean; consent_ids: string[] }[] = [];
  const skipped: { episode: number; file: string; why: string }[] = [];
  const consentIds = new Set<string>();
  for (const [i, ep] of eps.entries()) {
    const [dub] = await database
      .select({ id: dubJobs.id })
      .from(dubJobs)
      .where(and(eq(dubJobs.localization_id, loc.loc.id), eq(dubJobs.episode_id, ep.id), inArray(dubJobs.status, ["done", "approved"])))
      .orderBy(desc(dubJobs.created_at))
      .limit(1);
    if (!dub) continue;
    const [ls] = await database
      .select({ output: lipsyncJobs.output_asset_id })
      .from(lipsyncJobs)
      .where(and(eq(lipsyncJobs.localization_id, loc.loc.id), eq(lipsyncJobs.episode_id, ep.id), eq(lipsyncJobs.status, "done")))
      .orderBy(desc(lipsyncJobs.created_at))
      .limit(1);
    const assets = await database
      .select({ a: mediaAssets, m: complianceManifests })
      .from(mediaAssets)
      .leftJoin(complianceManifests, eq(complianceManifests.asset_id, mediaAssets.id))
      .where(and(eq(mediaAssets.workspace_id, job.workspaceId), isNull(mediaAssets.disabled_at), sql`(${mediaAssets.metadata}->>'dub_job_id' = ${dub.id}${ls?.output ? sql` or ${mediaAssets.id} = ${ls.output}` : sql``})`));
    const n = String(ep.number).padStart(3, "0");
    for (const { a, m } of assets) {
      const role = (a.metadata as { role?: string }).role ?? a.kind;
      const name = (a.metadata as { filename?: string }).filename ?? `${role}`;
      const folder = role === "srt" ? "subtitles" : role === "video" || role === "lipsync_video" ? "video" : "audio";
      const filePath = `${folder}/ep${n}_${role === "lipsync_video" ? "lipsync_" : ""}${name.replace(/^ep\d+_/, "").replace(/^episode_\d+_/, "")}`;
      if (["video", "lipsync_video", "mix"].includes(role) && !m) {
        skipped.push({ episode: ep.number, file: name, why: "made before compliance labelling; dub again to include it" });
        continue;
      }
      zip.file(filePath, await store.get(a.storage_key));
      if (m) {
        zip.file(`${filePath}.provenance.json`, JSON.stringify({ ...(m.provenance as object), sha256: m.sha256, label_applied: m.label_applied }, null, 2));
        for (const c of m.consent_ids) consentIds.add(c);
      }
      files.push({ path: filePath, sha256: m?.sha256 ?? a.checksum_sha256 ?? null, manifest_id: m?.id ?? null, ai_components: m?.ai_components ?? [], label_applied: m?.label_applied ?? false, consent_ids: m?.consent_ids ?? [] });
    }
    await deps.onProgress?.(((i + 1) / eps.length) * 80);
  }
  if (!files.length) throw new AppError("CONFLICT", "Nothing to deliver yet: dub at least one episode");
  const consents = consentIds.size ? await database.select().from(consentRecords).where(inArray(consentRecords.id, [...consentIds])) : [];
  const now = new Date();
  zip.file("consent_summary.pdf", await (deps.pdf ?? chromiumPdf)(consentSummaryHtml(loc.title ?? "Untitled series", lang, consents, now)));
  zip.file(
    "manifest.json",
    JSON.stringify(
      {
        kissa_package: 1,
        series: loc.title ?? null,
        language: lang,
        generated_at: now.toISOString(),
        ai_generated: true,
        declaration: job.declaration,
        consent_record_ids: [...consentIds],
        files,
        skipped,
        notice: "Contains synthetically generated audio/visuals, labelled in-video and in file metadata (India IT Amendment Rules 2026).",
      },
      null,
      2,
    ),
  );
  const body = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const id = randomUUID();
  const filename = `delivery_${lang}_${now.toISOString().slice(0, 10)}.zip`;
  const key = assetKey(job.workspaceId, "packages", id, filename);
  await store.put(key, body, "application/zip");
  await database.insert(mediaAssets).values({
    id,
    workspace_id: job.workspaceId,
    series_id: loc.seriesId,
    kind: "zip",
    storage_key: key,
    mime: "application/zip",
    bytes: body.length,
    checksum_sha256: createHash("sha256").update(body).digest("hex"),
    language: lang,
    metadata: { role: "delivery_package", localization_id: loc.loc.id, filename, files: files.length, skipped: skipped.length, declaration: job.declaration },
  });
  await audit({ workspaceId: job.workspaceId, actorId: job.userId, action: "export.delivery_package", target: { type: "media_asset", id }, payload: { language: lang, files: files.length, skipped: skipped.length } }, database);
  await deps.onProgress?.(100);
  return { asset_id: id, files: files.length, skipped };
}
