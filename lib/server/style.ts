import "server-only";
import { assertFeature } from "./billing/entitlements";
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { consentRecords, mediaAssets, styleSamples } from "@/db/schema";
import {
  classifySchema,
  STYLE_CONSENT_TEXT,
  STYLE_EXTENSIONS,
  styleConsentInput,
  styleExt,
  styleUploadInput,
  MAX_STYLE_FILE_BYTES,
  type SceneType,
  type StyleAssetMeta,
} from "@/lib/schemas/style";
import { chunkScript, truncateGraphemes } from "@/lib/style/chunker";
import { nfc } from "@/lib/text";
import { audit } from "./audit";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";
import { extractText } from "./extract";
import { logger } from "./logger";
import type { Gateway } from "./llm/gateway";
import { prompts as defaultPrompts } from "./llm/promptRegistry";
import { assetKey, type ObjectStorage } from "./storage";

interface Actor {
  userId: string;
}

const CLASSIFY_BATCH = 20;
const EMBED_BATCH = 64;

// ---------------------------------------------------------------------------
// Consent
// ---------------------------------------------------------------------------

export async function createStyleConsent(actor: Actor, workspaceId: string, raw: unknown, database: DB = defaultDb()) {
  const input = styleConsentInput.parse(raw);
  return database.transaction(async (tx) => {
    const [row] = await tx
      .insert(consentRecords)
      .values({
        workspace_id: workspaceId,
        type: "style_corpus",
        subject_name: nfc(input.name),
        scope: { statement: STYLE_CONSENT_TEXT, workspace_only: true, shareable: false },
        signed_at: new Date(),
        created_by: actor.userId,
      })
      .returning();
    await audit(
      { workspaceId, actorId: actor.userId, action: "consent.created", target: { type: "consent_record", id: row.id }, payload: { type: "style_corpus" } },
      tx,
    );
    return row;
  });
}

async function activeStyleConsent(workspaceId: string, consentId: string, database: DB) {
  const [c] = await database
    .select()
    .from(consentRecords)
    .where(
      and(
        eq(consentRecords.id, consentId),
        eq(consentRecords.workspace_id, workspaceId),
        eq(consentRecords.type, "style_corpus"),
        isNull(consentRecords.revoked_at),
      ),
    )
    .limit(1);
  if (!c) throw new AppError("BAD_REQUEST", "Confirm the rights statement before uploading");
  return c;
}

/** Revoke a style consent: it stops being retrievable at once; a job deletes samples and files. */
export async function revokeStyleConsent(actor: Actor, workspaceId: string, consentId: string, database: DB = defaultDb()) {
  return database.transaction(async (tx) => {
    const [c] = await tx
      .update(consentRecords)
      .set({ revoked_at: new Date() })
      .where(
        and(eq(consentRecords.id, consentId), eq(consentRecords.workspace_id, workspaceId), eq(consentRecords.type, "style_corpus"), isNull(consentRecords.revoked_at)),
      )
      .returning();
    if (!c) throw new AppError("NOT_FOUND", "Consent record not found or already revoked");
    await audit(
      { workspaceId, actorId: actor.userId, action: "consent.revoked", target: { type: "consent_record", id: c.id }, payload: { type: "style_corpus" } },
      tx,
    );
    return c;
  });
}

/** Job 'style.revoke': delete every sample and uploaded file linked to a revoked consent. */
export async function purgeRevokedConsent(
  data: { workspaceId: string; consentId: string; userId: string },
  deps: { storage: ObjectStorage; database?: DB },
) {
  const database = deps.database ?? defaultDb();
  const [c] = await database
    .select()
    .from(consentRecords)
    .where(and(eq(consentRecords.id, data.consentId), eq(consentRecords.workspace_id, data.workspaceId)))
    .limit(1);
  if (!c?.revoked_at) throw new AppError("CONFLICT", "Consent is not revoked");
  const assets = await styleAssetsForConsent(data.workspaceId, c.id, database);
  const deleted = await database
    .delete(styleSamples)
    .where(and(eq(styleSamples.consent_record_id, c.id), eq(styleSamples.workspace_id, data.workspaceId)))
    .returning({ id: styleSamples.id });
  for (const a of assets) {
    await deps.storage.delete(a.storage_key).catch(() => {});
    await database.delete(mediaAssets).where(eq(mediaAssets.id, a.id));
  }
  await audit(
    {
      workspaceId: data.workspaceId,
      actorId: data.userId,
      action: "style.samples_purged",
      target: { type: "consent_record", id: c.id },
      payload: { samples: deleted.length, files: assets.length },
    },
    database,
  );
  return { samples: deleted.length, files: assets.length };
}

async function styleAssetsForConsent(workspaceId: string, consentId: string, database: DB) {
  return database
    .select()
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.workspace_id, workspaceId),
        sql`${mediaAssets.metadata}->>'purpose' = 'style_corpus'`,
        sql`${mediaAssets.metadata}->>'consent_record_id' = ${consentId}`,
      ),
    );
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

/** Create media_assets rows and presigned PUT URLs for a batch of style files. */
export async function prepareStyleUploads(
  actor: Actor,
  workspaceId: string,
  raw: unknown,
  deps: { storage: ObjectStorage; database?: DB },
) {
  const database = deps.database ?? defaultDb();
  const input = styleUploadInput.parse(raw);
  await assertFeature(workspaceId, "style_memory", database);
  const consent = await activeStyleConsent(workspaceId, input.consent_id, database);
  const out: { asset_id: string; filename: string; url: string; mime: string }[] = [];
  for (const f of input.files) {
    const ext = styleExt(f.filename)!;
    const mime = STYLE_EXTENSIONS[ext];
    const filename = nfc(f.filename);
    const meta: StyleAssetMeta = { purpose: "style_corpus", filename, consent_record_id: consent.id, status: "uploading" };
    const [asset] = await database
      .insert(mediaAssets)
      .values({ workspace_id: workspaceId, kind: "other", storage_key: "pending", mime, bytes: f.bytes, metadata: meta })
      .returning();
    const key = assetKey(workspaceId, "style", asset.id, filename);
    await database.update(mediaAssets).set({ storage_key: key }).where(eq(mediaAssets.id, asset.id));
    out.push({ asset_id: asset.id, filename, mime, url: await deps.storage.presignPut(key, mime, f.bytes) });
  }
  await audit(
    { workspaceId, actorId: actor.userId, action: "style.upload_started", target: { type: "consent_record", id: consent.id }, payload: { files: out.length } },
    database,
  );
  return out;
}

/** Mark uploaded assets as queued; returns the ids that belong to this workspace. */
export async function queueStyleAssets(workspaceId: string, assetIds: string[], database: DB = defaultDb()) {
  const rows = await database
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.workspace_id, workspaceId), inArray(mediaAssets.id, assetIds), sql`${mediaAssets.metadata}->>'purpose' = 'style_corpus'`));
  if (rows.length !== assetIds.length) throw new AppError("NOT_FOUND", "Some files were not found");
  for (const r of rows) await setAssetMeta(database, r.id, { status: "queued" });
  return rows.map((r) => r.id);
}

async function setAssetMeta(database: DB, id: string, patch: Partial<StyleAssetMeta>) {
  await database
    .update(mediaAssets)
    .set({ metadata: sql`${mediaAssets.metadata} || ${JSON.stringify(patch)}::jsonb` })
    .where(eq(mediaAssets.id, id));
}

// ---------------------------------------------------------------------------
// Ingest (job 'style.ingest')
// ---------------------------------------------------------------------------

export interface StyleIngestData {
  workspaceId: string;
  userId: string;
  assetIds: string[];
}

export interface StyleDeps {
  storage: ObjectStorage;
  gateway: Pick<Gateway, "generateStructured" | "embed">;
  database?: DB;
  onProgress?: (pct: number) => Promise<void> | void;
}

export async function ingestStyleAssets(data: StyleIngestData, deps: StyleDeps) {
  const database = deps.database ?? defaultDb();
  const assets = await database
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.workspace_id, data.workspaceId), inArray(mediaAssets.id, data.assetIds)));
  const results: { asset_id: string; samples: number; error?: string }[] = [];
  for (const [n, asset] of assets.entries()) {
    const meta = asset.metadata as StyleAssetMeta;
    const report = (frac: number) => deps.onProgress?.(((n + frac) / assets.length) * 100);
    try {
      const [consent] = await database
        .select()
        .from(consentRecords)
        .where(and(eq(consentRecords.id, meta.consent_record_id), isNull(consentRecords.revoked_at)))
        .limit(1);
      if (!consent) throw new AppError("CONFLICT", "Consent was revoked");
      await setAssetMeta(database, asset.id, { status: "ingesting" });
      const head = await deps.storage.head(asset.storage_key);
      if (!head) throw new AppError("NOT_FOUND", "The file was not uploaded");
      if (head.bytes > MAX_STYLE_FILE_BYTES) throw new AppError("BAD_REQUEST", "File is larger than 20 MB");
      const bytes = await deps.storage.get(asset.storage_key);
      const ext = styleExt(meta.filename);
      if (!ext) throw new AppError("BAD_REQUEST", "Unsupported file type");
      const text = await extractText(ext, bytes);
      const chunks = chunkScript(text);
      if (chunks.length === 0) throw new AppError("BAD_REQUEST", "No script text found in the file");
      await report(0.1);

      const labels = await classifyChunks(chunks, data, deps.gateway, async (f) => report(0.1 + f * 0.5));
      const vectors: number[][] = [];
      for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
        vectors.push(...(await deps.gateway.embed(chunks.slice(i, i + EMBED_BATCH), { workspaceId: data.workspaceId, userId: data.userId })));
        await report(0.6 + ((i + EMBED_BATCH) / chunks.length) * 0.35);
      }
      await database.transaction(async (tx) => {
        await tx.delete(styleSamples).where(eq(styleSamples.asset_id, asset.id));
        for (let i = 0; i < chunks.length; i += 200) {
          await tx.insert(styleSamples).values(
            chunks.slice(i, i + 200).map((t, j) => ({
              workspace_id: data.workspaceId,
              consent_record_id: consent.id,
              asset_id: asset.id,
              source_filename: meta.filename,
              text: t,
              language: labels[i + j].language,
              genre: labels[i + j].genre === "other" ? null : labels[i + j].genre,
              scene_type: labels[i + j].scene_type,
              embedding: vectors[i + j],
            })),
          );
        }
        await tx
          .update(mediaAssets)
          .set({
            checksum_sha256: createHash("sha256").update(bytes).digest("hex"),
            bytes: bytes.length,
            metadata: sql`${mediaAssets.metadata} || ${JSON.stringify({ status: "ready", sample_count: chunks.length, error: null })}::jsonb`,
          })
          .where(eq(mediaAssets.id, asset.id));
      });
      results.push({ asset_id: asset.id, samples: chunks.length });
    } catch (err) {
      if (!(err instanceof AppError)) logger.error({ err, assetId: asset.id }, "style ingest failed");
      const message = err instanceof AppError ? err.message : "Could not process this file";
      await setAssetMeta(database, asset.id, { status: "failed", error: message });
      results.push({ asset_id: asset.id, samples: 0, error: message });
    }
    await report(1);
  }
  await audit(
    {
      workspaceId: data.workspaceId,
      actorId: data.userId,
      action: "style.ingested",
      payload: { files: results.length, samples: results.reduce((a, r) => a + r.samples, 0), failed: results.filter((r) => r.error).length },
    },
    database,
  );
  return { files: results };
}

type Label = { language: string; genre: string; scene_type: SceneType };

async function classifyChunks(
  chunks: string[],
  data: StyleIngestData,
  gw: Pick<Gateway, "generateStructured">,
  progress: (f: number) => Promise<void>,
): Promise<Label[]> {
  const labels: Label[] = new Array(chunks.length);
  for (let start = 0; start < chunks.length; start += CLASSIFY_BATCH) {
    const batch = chunks.slice(start, start + CLASSIFY_BATCH).map((text, k) => ({ i: k, text }));
    const p = defaultPrompts().render("style.classify", { chunks_json: JSON.stringify(batch) });
    const { data: out } = await gw.generateStructured(
      {
        feature: "style.classify",
        system: p.system,
        messages: [{ role: "user", content: p.user }],
        maxTokens: 2000,
        temperature: 0,
        jsonMode: true,
        workspaceId: data.workspaceId,
        userId: data.userId,
        promptId: p.id,
        promptVersion: p.version,
      },
      classifySchema,
    );
    for (const item of out.items) {
      if (item.i < batch.length) labels[start + item.i] = item;
    }
    await progress(Math.min(1, (start + CLASSIFY_BATCH) / chunks.length));
  }
  // Anything the model skipped gets neutral labels; language falls back to the script.
  for (let i = 0; i < chunks.length; i++) {
    labels[i] ??= { language: /[ऀ-ॿ]/.test(chunks[i]) ? "hi" : "hinglish", genre: "other", scene_type: "other" };
  }
  return labels;
}

// ---------------------------------------------------------------------------
// Retrieval
// ---------------------------------------------------------------------------

export interface StyleExample {
  id: string;
  text: string;
  language: string;
  genre: string | null;
  scene_type: string | null;
  source_filename: string | null;
  similarity: number;
  score: number;
}

/**
 * Retrieve style examples by cosine similarity (pgvector), only from this workspace, only in
 * `language`, never from a revoked consent. Matching genre / scene type get a small boost.
 */
export async function retrieveStyleExamples(
  args: {
    workspaceId: string;
    language: string;
    genre?: string | null;
    sceneTypes?: string[];
    queryText?: string;
    queryVector?: number[];
    k?: number;
    userId?: string;
  },
  deps: { gateway?: Pick<Gateway, "embed">; database?: DB } = {},
): Promise<StyleExample[]> {
  const database = deps.database ?? defaultDb();
  const k = args.k ?? 4;
  let vec = args.queryVector;
  if (!vec) {
    if (!args.queryText || !deps.gateway) throw new Error("retrieveStyleExamples needs queryVector or queryText + gateway");
    [vec] = await deps.gateway.embed([args.queryText], { workspaceId: args.workspaceId, userId: args.userId });
  }
  const literal = `[${vec.join(",")}]`;
  const rows = await database
    .select({
      id: styleSamples.id,
      text: styleSamples.text,
      language: styleSamples.language,
      genre: styleSamples.genre,
      scene_type: styleSamples.scene_type,
      source_filename: styleSamples.source_filename,
      similarity: sql<number>`1 - (${styleSamples.embedding} <=> ${literal}::vector)`.mapWith(Number),
    })
    .from(styleSamples)
    .innerJoin(consentRecords, eq(consentRecords.id, styleSamples.consent_record_id))
    .where(
      and(
        eq(styleSamples.workspace_id, args.workspaceId),
        eq(consentRecords.workspace_id, args.workspaceId),
        eq(styleSamples.language, args.language),
        isNull(consentRecords.revoked_at),
        sql`${styleSamples.embedding} is not null`,
      ),
    )
    .orderBy(sql`${styleSamples.embedding} <=> ${literal}::vector`)
    .limit(Math.max(k * 8, 32));
  const scenes = new Set(args.sceneTypes ?? []);
  return rows
    .map((r) => ({
      ...r,
      text: truncateGraphemes(r.text, 600),
      score: r.similarity + (args.genre && r.genre === args.genre ? 0.05 : 0) + (r.scene_type && scenes.has(r.scene_type) ? 0.05 : 0),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

// ---------------------------------------------------------------------------
// Listing & delete
// ---------------------------------------------------------------------------

export async function listStyleLibrary(workspaceId: string, database: DB = defaultDb()) {
  const consents = await database
    .select()
    .from(consentRecords)
    .where(and(eq(consentRecords.workspace_id, workspaceId), eq(consentRecords.type, "style_corpus")))
    .orderBy(desc(consentRecords.created_at));
  const files = await database
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.workspace_id, workspaceId), sql`${mediaAssets.metadata}->>'purpose' = 'style_corpus'`))
    .orderBy(desc(mediaAssets.created_at));
  const counts = await database
    .select({
      asset_id: styleSamples.asset_id,
      language: styleSamples.language,
      n: sql<number>`count(*)`.mapWith(Number),
    })
    .from(styleSamples)
    .where(eq(styleSamples.workspace_id, workspaceId))
    .groupBy(styleSamples.asset_id, styleSamples.language);
  const byLanguage: Record<string, number> = {};
  for (const c of counts) byLanguage[c.language] = (byLanguage[c.language] ?? 0) + c.n;
  return {
    consents: consents.map((c) => ({ id: c.id, name: c.subject_name, signed_at: c.signed_at, revoked_at: c.revoked_at })),
    files: files.map((f) => {
      const meta = f.metadata as StyleAssetMeta;
      const langs: Record<string, number> = {};
      for (const c of counts.filter((x) => x.asset_id === f.id)) langs[c.language] = c.n;
      return {
        id: f.id,
        filename: meta.filename,
        consent_id: meta.consent_record_id,
        status: meta.status,
        error: meta.error ?? null,
        bytes: f.bytes,
        samples: Object.values(langs).reduce((a, b) => a + b, 0),
        languages: langs,
        created_at: f.created_at,
      };
    }),
    byLanguage,
  };
}

export async function deleteStyleFile(actor: Actor, workspaceId: string, assetId: string, deps: { storage: ObjectStorage; database?: DB }) {
  const database = deps.database ?? defaultDb();
  const [asset] = await database
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.workspace_id, workspaceId), sql`${mediaAssets.metadata}->>'purpose' = 'style_corpus'`))
    .limit(1);
  if (!asset) throw new AppError("NOT_FOUND", "File not found");
  const removed = await database.transaction(async (tx) => {
    const del = await tx.delete(styleSamples).where(eq(styleSamples.asset_id, asset.id)).returning({ id: styleSamples.id });
    await tx.delete(mediaAssets).where(eq(mediaAssets.id, asset.id));
    await audit(
      {
        workspaceId,
        actorId: actor.userId,
        action: "style.file_deleted",
        target: { type: "media_asset", id: asset.id },
        payload: { filename: (asset.metadata as StyleAssetMeta).filename, samples: del.length },
      },
      tx,
    );
    return del.length;
  });
  await deps.storage.delete(asset.storage_key).catch(() => {});
  return { samples: removed };
}
