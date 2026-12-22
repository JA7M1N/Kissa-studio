/**
 * Compliance finaliser (Prompt 16): the last step of every dub, lip-sync and video export.
 * a) consent pre-check for cloned voices, b) visible label (video), c) persistent metadata,
 * d) sha256, e) ffprobe verification. The manifest row is written once the asset exists
 * (recordManifest). Product behaviour, not legal advice. TODO(legal): counsel review.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { complianceManifests, consentRecords, platformProfiles, series as seriesTable, voices } from "@/db/schema";
import { resolveLabel, type AiComponent, type LabelSpec, type UserDeclaration } from "@/lib/compliance";
import type { DB } from "@/lib/server/db";
import { AppError } from "@/lib/server/errors";
import { consentAllowsClone } from "@/lib/server/voices";
import { ffmpeg as defaultFfmpeg, probe as defaultProbe, type Probe } from "./ffmpeg";

export interface FinalizeInput {
  file: string;
  kind: "video" | "audio" | "srt";
  workspaceId: string;
  seriesId: string;
  language: string;
  /** voices.id of every voice heard in the file */
  voiceIds: string[];
  components: AiComponent[];
  models: string[];
  declaration?: UserDeclaration | null;
  /** Override the platform profile's label (tests, previews). */
  label?: LabelSpec;
  now?: Date;
}

export interface Finalized {
  file: string;
  manifestId: string;
  sha256: string;
  consentIds: string[];
  labelApplied: boolean;
  metadataEmbedded: boolean;
  components: AiComponent[];
  declaration: UserDeclaration | Record<string, never>;
  provenance: Provenance;
  /** SRTs: the provenance JSON to store next to the file as <name>.provenance.json */
  sidecar?: Buffer;
}

export interface Provenance {
  kissa_ai_generated: true;
  kissa_ai_components: string;
  kissa_manifest_id: string;
  kissa_workspace: string;
  kissa_created_at: string;
  kissa_models: string;
  kissa_consent_ids: string;
  language: string;
}

export interface FinalizeDeps {
  database: DB;
  ffmpeg?: (args: string[], timeoutMs?: number) => Promise<unknown>;
  probe?: (file: string) => Promise<Probe>;
}

/** a) Every voice is a library voice, or cloned with a valid consent for this language and series. */
export async function checkVoiceConsent(database: DB, voiceIds: string[], language: string, seriesId: string, now = new Date()): Promise<string[]> {
  if (!voiceIds.length) return [];
  const rows = await database.select().from(voices).where(inArray(voices.id, [...new Set(voiceIds)]));
  const cloned = rows.filter((v) => v.is_cloned);
  if (rows.length < new Set(voiceIds).size) throw new AppError("CONSENT_MISSING", "A voice used in this file no longer exists");
  if (!cloned.length) return [];
  const ids = [...new Set(cloned.map((v) => v.consent_record_id).filter((x): x is string => !!x))];
  const consents = ids.length ? await database.select().from(consentRecords).where(inArray(consentRecords.id, ids)) : [];
  for (const v of cloned) {
    const c = consents.find((x) => x.id === v.consent_record_id);
    const problem = c ? consentAllowsClone(c, language, seriesId, now) : "No consent record";
    if (problem) throw new AppError("CONSENT_MISSING", `Cloned voice “${v.display_name}”: ${problem}`);
  }
  return ids;
}

const ASS_ALIGN: Record<LabelSpec["position"], number> = { "top-left": 7, "top-right": 9, "bottom-left": 1, "bottom-right": 3 };

function assTime(ms: number) {
  const cs = Math.max(0, Math.round(ms / 10));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
}

/**
 * b) The label as an ASS overlay. libass shapes Indic scripts correctly (plain drawtext does
 * not without HarfBuzz), and falls back across Noto fonts for mixed Latin + Devanagari.
 * Safe area for 9:16: 6% from the sides, 8% from the top/bottom (platform UI lives there).
 */
export function labelAss(spec: LabelSpec, width: number, height: number, durationMs: number): string {
  const size = Math.max(10, Math.round((height * spec.size_pct) / 100));
  const alpha = Math.round((1 - spec.opacity) * 255)
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
  const boxAlpha = Math.round(Math.min(1, 1 - spec.opacity * 0.6) * 255)
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
  const end = spec.duration_s ? Math.min(durationMs, spec.duration_s * 1000) : durationMs;
  const text = spec.text.replace(/[{}\\]/g, "").replace(/\n/g, "\\N");
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Label,Noto Sans,${size},&H${alpha}FFFFFF,&H${alpha}FFFFFF,&H${boxAlpha}000000,&H${boxAlpha}000000,1,0,0,0,100,100,0,0,3,${Math.max(2, Math.round(size / 5))},0,${ASS_ALIGN[spec.position]},${Math.round(width * 0.06)},${Math.round(width * 0.06)},${Math.round(height * 0.08)},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    `Dialogue: 0,${assTime(0)},${assTime(end)},Label,,0,0,0,,${text}`,
    "",
  ].join("\n");
}

const filterPath = (p: string) => p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");

function metaArgs(p: Provenance): string[] {
  const json = JSON.stringify(p);
  return [
    "-metadata",
    `comment=${json}`,
    "-metadata",
    `description=AI-generated content (${p.kissa_ai_components}). Kissa manifest ${p.kissa_manifest_id}`,
    ...Object.entries(p).flatMap(([k, v]) => (k.startsWith("kissa_") ? ["-metadata", `${k}=${String(v)}`] : [])),
  ];
}

/** b) + c) for MP4: burn the label (video re-encode, audio copied) and write kissa_* tags. */
export function videoFinalizeArgs(input: string, assFile: string | null, output: string, p: Provenance): string[] {
  return [
    "-i",
    input,
    ...(assFile ? ["-vf", `ass=filename='${filterPath(assFile)}'`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"] : ["-c:v", "copy"]),
    "-c:a",
    "copy",
    "-map_metadata",
    "-1",
    ...metaArgs(p),
    "-movflags",
    "+faststart+use_metadata_tags",
    output,
  ];
}

/** c) for WAV: LIST/INFO ICMT (comment) and a BWF bext description. */
export function wavFinalizeArgs(input: string, output: string, p: Provenance): string[] {
  return [
    "-i",
    input,
    "-c",
    "copy",
    "-map_metadata",
    "-1",
    "-metadata",
    `comment=${JSON.stringify(p)}`,
    "-metadata",
    // bext description is limited to 256 bytes
    `description=kissa_ai_generated=true;kissa_manifest_id=${p.kissa_manifest_id};kissa_ai_components=${p.kissa_ai_components}`.slice(0, 256),
    "-write_bext",
    "1",
    output,
  ];
}

/** e) The finalised file must carry the provenance; returns a problem or null. */
export function verifyTags(kind: "video" | "audio", tags: Record<string, string> | undefined, manifestId: string): string | null {
  const t = tags ?? {};
  if (kind === "video") {
    for (const k of ["kissa_ai_generated", "kissa_ai_components", "kissa_manifest_id", "kissa_workspace", "kissa_created_at", "kissa_models", "kissa_consent_ids"]) if (!(k in t)) return `Missing metadata key ${k}`;
    if (t.kissa_manifest_id !== manifestId) return "Manifest id mismatch";
    return null;
  }
  try {
    const j = JSON.parse(t.comment ?? "") as Partial<Provenance>;
    return j.kissa_ai_generated === true && j.kissa_manifest_id === manifestId ? null : "Comment metadata is incomplete";
  } catch {
    return "Missing comment metadata";
  }
}

async function labelForSeries(database: DB, seriesId: string, components: AiComponent[]) {
  if (!/^[0-9a-f-]{36}$/i.test(seriesId)) return resolveLabel({}, components);
  const [row] = await database
    .select({ spec: platformProfiles.delivery_spec })
    .from(seriesTable)
    .leftJoin(platformProfiles, eq(platformProfiles.id, seriesTable.platform_profile_id))
    .where(eq(seriesTable.id, seriesId));
  return resolveLabel(row?.spec ?? {}, components);
}

export async function finalizeMedia(input: FinalizeInput, deps: FinalizeDeps): Promise<Finalized> {
  const ff = deps.ffmpeg ?? defaultFfmpeg;
  const probe = deps.probe ?? defaultProbe;
  const now = input.now ?? new Date();
  const consentIds = await checkVoiceConsent(deps.database, input.voiceIds, input.language, input.seriesId, now);
  const manifestId = randomUUID();
  const components = [...new Set(input.components)];
  const provenance: Provenance = {
    kissa_ai_generated: true,
    kissa_ai_components: components.join("|"),
    kissa_manifest_id: manifestId,
    kissa_workspace: input.workspaceId,
    kissa_created_at: now.toISOString(),
    kissa_models: [...new Set(input.models)].join("|") || "none",
    kissa_consent_ids: consentIds.join("|") || "none",
    language: input.language,
  };
  const base = { manifestId, consentIds, components, declaration: input.declaration ?? {}, provenance };
  const sha = async (f: string) => createHash("sha256").update(await readFile(f)).digest("hex");

  if (input.kind === "srt") {
    // SRT has no metadata slot: a sidecar <name>.provenance.json travels with it.
    return { ...base, file: input.file, sha256: await sha(input.file), labelApplied: false, metadataEmbedded: false, sidecar: Buffer.from(JSON.stringify(provenance, null, 2)) };
  }

  const dir = path.dirname(input.file);
  const ext = path.extname(input.file) || (input.kind === "video" ? ".mp4" : ".wav");
  const out = path.join(dir, `${path.basename(input.file, ext)}.final${ext}`);
  let labelApplied = false;
  if (input.kind === "video") {
    const before = await probe(input.file);
    const v = before.streams.find((s) => s.type === "video");
    if (!v?.width || !v.height) throw new AppError("BAD_REQUEST", "The file has no video stream to label");
    const spec = input.label ?? (await labelForSeries(deps.database, input.seriesId, components));
    const ass = path.join(dir, `label-${manifestId}.ass`);
    await writeFile(ass, labelAss(spec, v.width, v.height, before.duration_ms), "utf8");
    await ff(videoFinalizeArgs(input.file, ass, out, provenance), 600_000);
    labelApplied = true;
  } else {
    await ff(wavFinalizeArgs(input.file, out, provenance), 120_000);
  }
  const problem = verifyTags(input.kind, (await probe(out)).tags, manifestId);
  if (problem) throw new AppError("INTERNAL", `Compliance metadata check failed: ${problem}`);
  await rename(out, input.file);
  return { ...base, file: input.file, sha256: await sha(input.file), labelApplied, metadataEmbedded: true };
}

/** d) The manifest row, once the asset exists. */
export async function recordManifest(database: Pick<DB, "insert">, assetId: string, f: Finalized) {
  await database.insert(complianceManifests).values({
    id: f.manifestId,
    asset_id: assetId,
    label_applied: f.labelApplied,
    metadata_embedded: f.metadataEmbedded,
    ai_components: f.components,
    consent_ids: f.consentIds,
    user_declaration: f.declaration,
    sha256: f.sha256,
    provenance: f.provenance,
  });
}

/** Optional (flag 'c2pa'): C2PA content-credentials signing. Interface only, not implemented. */
export interface C2paSigner {
  sign(file: string, manifest: Provenance): Promise<string>;
}
export const c2paSigner: C2paSigner | null = null;
