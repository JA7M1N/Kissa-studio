import "server-only";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { episodes, mediaAssets, scriptVersions, workspaces } from "@/db/schema";
import type { ExportData, ExportEpisode } from "@/lib/exports/types";
import { scriptForSeries } from "@/lib/languages";
import { beatSchema } from "@/lib/schemas/beats";
import { shotListSchema, type ExportOptions, type Shot } from "@/lib/schemas/exports";
import type { ScriptContent } from "@/lib/schemas/script";
import { getBible, sectionsOf } from "./bible";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";
import type { Gateway } from "./llm/gateway";
import { prompts as defaultPrompts } from "./llm/promptRegistry";
import { getSeries, seriesDisplayTitle } from "./series";
import { storage as defaultStorage, type ObjectStorage } from "./storage";

/** Load everything an export needs. Approved versions only by default, else the latest. */
export async function loadExportData(workspaceId: string, seriesId: string, userId: string, opts: ExportOptions, database: DB = defaultDb()): Promise<ExportData> {
  const s = await getSeries(workspaceId, seriesId, database);
  const [ws] = await database.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const conds = [eq(episodes.series_id, s.id)];
  if (opts.from) conds.push(gte(episodes.number, opts.from));
  if (opts.to) conds.push(lte(episodes.number, opts.to));
  if (opts.approved_only) conds.push(eq(episodes.status, "approved"));
  const rows = await database.select().from(episodes).where(and(...conds)).orderBy(asc(episodes.number));
  const out: ExportEpisode[] = [];
  const authorIds = new Set<string>();
  for (const r of rows) {
    const [v] = opts.approved_only
      ? r.current_version_id
        ? await database.select().from(scriptVersions).where(eq(scriptVersions.id, r.current_version_id))
        : []
      : await database.select().from(scriptVersions).where(eq(scriptVersions.episode_id, r.id)).orderBy(desc(scriptVersions.version_no)).limit(1);
    if (!v) continue;
    const content = v.content as ScriptContent;
    const cached = shotListSchema.safeParse((v.metadata as { shotlist?: unknown })?.shotlist);
    const beat = beatSchema.safeParse(r.beat);
    const versions = await database
      .selectDistinct({ author_id: scriptVersions.author_id })
      .from(scriptVersions)
      .where(and(eq(scriptVersions.episode_id, r.id), inArray(scriptVersions.source, ["human", "mixed"]), lte(scriptVersions.version_no, v.version_no)));
    versions.forEach((x) => x.author_id && authorIds.add(x.author_id));
    out.push({
      id: r.id,
      number: r.number,
      title: r.title,
      status: r.status,
      version_id: v.id,
      version_no: v.version_no,
      ai_share_pct: v.ai_share_pct,
      est_total_ms: content.est_total_ms,
      blocks: content.blocks,
      beat: beat.success ? beat.data : null,
      shots: cached.success ? cached.data.shots : null,
    });
  }
  if (out.length === 0) throw new AppError("CONFLICT", opts.approved_only ? "No approved episodes in that range. Approve some or export latest drafts." : "No scripts in that range yet.");
  let credited = opts.credited_writers;
  if (!credited?.length) {
    if (authorIds.size === 0) authorIds.add(userId);
    const users = await database.execute<{ email: string | null; phone: string | null }>(sql`select email, phone from auth.users where id in (${sql.join([...authorIds].map((id) => sql`${id}::uuid`), sql`, `)}) order by email`);
    credited = Array.from(users).map((u) => u.email ?? u.phone ?? "Writer");
  }
  return {
    series: { id: s.id, title: seriesDisplayTitle(s), language: s.language, script: scriptForSeries(s.language, s.script_system), genre: s.genre, logline: s.logline },
    studio: ws?.name ?? "",
    credited_writers: credited,
    ai_disclosure: opts.ai_disclosure,
    watermark: opts.watermark,
    include_beats: opts.include_beats,
    episodes: out,
    bible: sectionsOf(await getBible(s.id, database)) as Record<string, unknown>,
    exported_at: new Date().toISOString(),
  };
}

/** Generate missing shot lists (cheap model) and cache them on the version's metadata. */
export async function ensureShotLists(data: ExportData, ctx: { workspaceId: string; userId: string }, deps: { gateway: Pick<Gateway, "generateStructured">; database?: DB; onEach?: () => Promise<void> | void }) {
  const database = deps.database ?? defaultDb();
  for (const e of data.episodes) {
    if (e.shots) continue;
    const p = defaultPrompts().render("export.shotlist", { number: e.number, script_json: JSON.stringify(e.blocks.map(({ id, type, ...rest }) => ({ id, type, ...rest, est_ms: undefined }))) });
    const { data: out } = await deps.gateway.generateStructured(
      {
        feature: "export.shotlist",
        system: p.system,
        messages: [{ role: "user", content: p.user }],
        maxTokens: 4000,
        jsonMode: true,
        language: data.series.language,
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        promptId: p.id,
        promptVersion: p.version,
      },
      shotListSchema,
    );
    const ids = new Set(e.blocks.map((b) => b.id));
    const shots: Shot[] = out.shots.map((s, i) => ({ ...s, shot_no: i + 1, block_ids: s.block_ids.filter((b) => ids.has(b)) })).filter((s) => s.block_ids.length);
    e.shots = shots;
    await database
      .update(scriptVersions)
      .set({ metadata: sql`${scriptVersions.metadata} || ${JSON.stringify({ shotlist: { shots } })}::jsonb` })
      .where(eq(scriptVersions.id, e.version_id));
    await deps.onEach?.();
  }
}

export async function listExports(workspaceId: string, seriesId: string, database: DB = defaultDb()) {
  const s = await getSeries(workspaceId, seriesId, database);
  return database
    .select({ id: mediaAssets.id, kind: mediaAssets.kind, bytes: mediaAssets.bytes, created_at: mediaAssets.created_at, metadata: mediaAssets.metadata })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.workspace_id, workspaceId), eq(mediaAssets.series_id, s.id), sql`${mediaAssets.metadata} ? 'export_kind'`))
    .orderBy(desc(mediaAssets.created_at))
    .limit(30);
}

/** One-hour signed download URL for an export asset in this workspace. */
export async function exportDownloadUrl(workspaceId: string, assetId: string, deps: { database?: DB; storage?: ObjectStorage } = {}) {
  const database = deps.database ?? defaultDb();
  if (!/^[0-9a-f-]{36}$/i.test(assetId)) throw new AppError("NOT_FOUND", "File not found");
  const [a] = await database.select().from(mediaAssets).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.workspace_id, workspaceId)));
  if (!a) throw new AppError("NOT_FOUND", "File not found");
  if (a.disabled_at) throw new AppError("GONE", "This file was disabled after a takedown request");
  const name = (a.metadata as { filename?: string }).filename ?? a.storage_key.split("/").pop();
  return (deps.storage ?? defaultStorage()).presignGet(a.storage_key, 3600, name);
}
