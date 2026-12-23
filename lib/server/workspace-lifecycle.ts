import "server-only";
import JSZip from "jszip";
import { and, eq, isNotNull, lte, sql } from "drizzle-orm";
import { auditLog, members, workspaces } from "@/db/schema";
import { audit } from "./audit";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";
import { assetKey, storage as defaultStorage, type ObjectStorage } from "./storage";

/** Days between "delete workspace" and the hard delete. */
export const PURGE_AFTER_DAYS = 30;
/** Media files are put in the export ZIP up to this total; past it the ZIP lists their keys. */
const MAX_MEDIA_BYTES = 200 * 1024 * 1024;

type Actor = { workspaceId: string; userId: string };

async function assertOwner(actor: Actor, database: DB) {
  const [m] = await database
    .select({ role: members.role })
    .from(members)
    .where(and(eq(members.workspace_id, actor.workspaceId), eq(members.user_id, actor.userId)))
    .limit(1);
  if (m?.role !== "owner") throw new AppError("FORBIDDEN", "Only the workspace owner can do that");
}

/**
 * Owner deletes the workspace: hidden at once, hard-deleted after 30 days.
 * The owner must type the workspace slug to confirm.
 */
export async function softDeleteWorkspace(actor: Actor, confirmSlug: string, database: DB = defaultDb(), now = new Date()) {
  await assertOwner(actor, database);
  const [ws] = await database.select().from(workspaces).where(eq(workspaces.id, actor.workspaceId)).limit(1);
  if (!ws || ws.deleted_at) throw new AppError("NOT_FOUND", "Workspace not found");
  if (confirmSlug.trim() !== ws.slug) throw new AppError("VALIDATION_FAILED", "Type the workspace's URL name exactly to confirm");
  const purgeAfter = new Date(now.getTime() + PURGE_AFTER_DAYS * 86_400_000);
  await database.transaction(async (tx) => {
    await tx.update(workspaces).set({ deleted_at: now, purge_after: purgeAfter }).where(eq(workspaces.id, ws.id));
    await audit({ workspaceId: ws.id, actorId: actor.userId, action: "workspace.delete", target: { type: "workspace", id: ws.id }, payload: { purge_after: purgeAfter.toISOString() } }, tx);
  });
  return { purge_after: purgeAfter.toISOString() };
}

/** Platform staff undo a deletion before the purge runs. */
export async function restoreWorkspace(workspaceId: string, adminUserId: string, database: DB = defaultDb()) {
  const [ws] = await database.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!ws) throw new AppError("NOT_FOUND", "Workspace not found");
  if (!ws.deleted_at) return { restored: false };
  await database.transaction(async (tx) => {
    await tx.update(workspaces).set({ deleted_at: null, purge_after: null }).where(eq(workspaces.id, workspaceId));
    await audit({ workspaceId, actorId: adminUserId, action: "admin.workspace.restore", target: { type: "workspace", id: workspaceId } }, tx);
  });
  return { restored: true };
}

function rowsOf<T>(r: unknown): T[] {
  return (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[];
}

/** Every storage key the workspace owns (media assets, voice samples, exports under ws/<id>/). */
async function storageKeys(workspaceId: string, database: DB): Promise<string[]> {
  const r = await database.execute(sql`
    select storage_key as key from media_assets where workspace_id = ${workspaceId}
    union select sample_key from voices where workspace_id = ${workspaceId} and sample_key is not null`);
  return rowsOf<{ key: string }>(r).map((x) => x.key);
}

/**
 * Daily cron: hard-delete workspaces whose 30 days are up. Removes storage objects first,
 * then the workspace row (child rows cascade). An audit row with no workspace survives.
 */
export async function purgeDeletedWorkspaces(deps: { database?: DB; storage?: ObjectStorage; now?: Date } = {}) {
  const database = deps.database ?? defaultDb();
  const store = deps.storage ?? defaultStorage();
  const now = deps.now ?? new Date();
  const due = await database
    .select({ id: workspaces.id, slug: workspaces.slug })
    .from(workspaces)
    .where(and(isNotNull(workspaces.deleted_at), lte(workspaces.purge_after, now)));
  const purged: string[] = [];
  for (const ws of due) {
    const keys = await storageKeys(ws.id, database);
    for (const key of keys) await store.delete(key);
    await database.transaction(async (tx) => {
      // Voice rows reference consent records and castings reference voices with RESTRICT; clear them first.
      await tx.execute(sql`delete from voice_castings where voice_id in (select id from voices where workspace_id = ${ws.id})`);
      await tx.execute(sql`delete from voices where workspace_id = ${ws.id}`);
      await tx.delete(workspaces).where(eq(workspaces.id, ws.id));
      await tx.insert(auditLog).values({ workspace_id: null, actor_id: null, action: "workspace.purge", target_type: "workspace", target_id: ws.id, payload: { slug: ws.slug, objects_deleted: keys.length } });
    });
    purged.push(ws.id);
  }
  return { purged };
}

/** Tables exported, discovered from the live schema: anything keyed to the workspace or its series/episodes. */
async function exportTables(database: DB) {
  const r = await database.execute(sql`
    select table_name, string_agg(column_name, ',') as cols
    from information_schema.columns
    where table_schema = 'public' and column_name in ('workspace_id', 'series_id', 'episode_id', 'localization_id')
    group by table_name order by table_name`);
  return rowsOf<{ table_name: string; cols: string }>(r).map((t) => ({ name: t.table_name, cols: t.cols.split(",") }));
}

const SKIP_TABLES = new Set(["rate_limits", "public_usage", "leads"]);

/**
 * Builds a ZIP of everything in the workspace: one JSON file per table, plus media files
 * (up to 200 MB; past that, a manifest of keys). Saved under ws/<id>/exports/ and returned as a key.
 */
export async function exportWorkspaceData(
  actor: Actor,
  deps: { database?: DB; storage?: ObjectStorage; onProgress?: (p: number) => Promise<void> } = {},
) {
  const database = deps.database ?? defaultDb();
  const store = deps.storage ?? defaultStorage();
  await assertOwner(actor, database);
  const ws = actor.workspaceId;
  const zip = new JSZip();
  const [w] = await database.select().from(workspaces).where(eq(workspaces.id, ws)).limit(1);
  zip.file("workspace.json", JSON.stringify(w, null, 2));
  const tables = (await exportTables(database)).filter((t) => !SKIP_TABLES.has(t.name));
  let i = 0;
  for (const t of tables) {
    const where = t.cols.includes("workspace_id")
      ? sql`workspace_id = ${ws}`
      : t.cols.includes("series_id")
        ? sql`series_id in (select id from series where workspace_id = ${ws})`
        : t.cols.includes("episode_id")
          ? sql`episode_id in (select e.id from episodes e join series s on s.id = e.series_id where s.workspace_id = ${ws})`
          : sql`localization_id in (select l.id from localizations l join series s on s.id = l.series_id where s.workspace_id = ${ws})`;
    const rows = rowsOf<Record<string, unknown>>(await database.execute(sql`select * from ${sql.identifier(t.name)} where ${where}`));
    // Embeddings are large and useless outside the product.
    for (const row of rows) delete row.embedding;
    if (rows.length) zip.file(`data/${t.name}.json`, JSON.stringify(rows, null, 2));
    await deps.onProgress?.(Math.round((++i / tables.length) * 60));
  }
  const media = rowsOf<{ id: string; storage_key: string; bytes: number }>(
    await database.execute(sql`select id, storage_key, bytes from media_assets where workspace_id = ${ws} and disabled_at is null order by created_at`),
  );
  const total = media.reduce((s, m) => s + Number(m.bytes), 0);
  if (total <= MAX_MEDIA_BYTES) {
    let j = 0;
    for (const m of media) {
      const body = await store.get(m.storage_key).catch(() => null);
      if (body) zip.file(`media/${m.storage_key.replace(`ws/${ws}/`, "")}`, body);
      await deps.onProgress?.(60 + Math.round((++j / Math.max(1, media.length)) * 30));
    }
  } else {
    zip.file("media/MANIFEST.json", JSON.stringify({ note: "Media is larger than 200 MB; download files from the app or ask support for a bulk transfer.", files: media }, null, 2));
  }
  zip.file("README.txt", "Kissa Studio workspace export. You own all inputs and outputs in this archive.\ndata/*.json: one file per table. media/: your uploaded and generated files.\n");
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const key = assetKey(ws, "exports", crypto.randomUUID(), `workspace-export-${new Date().toISOString().slice(0, 10)}.zip`);
  await store.put(key, buf, "application/zip");
  await audit({ workspaceId: ws, actorId: actor.userId, action: "workspace.export", target: { type: "workspace", id: ws }, payload: { bytes: buf.length, tables: tables.length } }, database);
  await deps.onProgress?.(100);
  return { key, bytes: buf.length };
}
