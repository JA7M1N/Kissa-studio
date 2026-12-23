import "server-only";
import { track } from "./analytics";
import { assertFeature } from "./billing/entitlements";
import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  characters as charactersTable,
  comments,
  episodes,
  glossaryTerms,
  members,
  notifications,
  reviewLinks,
  scriptVersions,
  series as seriesTable,
  workspaces,
} from "@/db/schema";
import type { Episode } from "@/db/types";
import { can, type Role } from "@/lib/authz";
import { charsPerSecond, scriptForSeries } from "@/lib/languages";
import { beatSchema } from "@/lib/schemas/beats";
import {
  commentInput,
  guestCommentInput,
  labelVersionInput,
  lockInput,
  markReadInput,
  resolveCommentInput,
  REWRITE_PRESETS,
  reviewLinkInput,
  rewriteSelectionInput,
  saveVersionInput,
  workflowInput,
} from "@/lib/schemas/editor";
import { selectionOutputSchema, type Block, type ScriptContent } from "@/lib/schemas/script";
import { aiSharePct } from "@/lib/script/diff";
import { estimate } from "@/lib/script/length";
import { audit } from "./audit";
import { episodeInWorkspace } from "./beats";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";
import type { Gateway } from "./llm/gateway";
import { call, saveVersion, scriptVars } from "./scripts";
import { getSeries, seriesDisplayTitle } from "./series";

export interface Actor {
  workspaceId: string;
  userId: string;
  role: Role;
}

export const LOCK_TTL_MS = 60_000;
const LOCKED_STATUSES = ["approved", "locked"] as const;

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

/** Head writers and above edit any episode; writers only their own (or unassigned) ones. */
export function canEdit(actor: Pick<Actor, "role" | "userId">, ep: Pick<Episode, "assignee_id" | "status">): boolean {
  if ((LOCKED_STATUSES as readonly string[]).includes(ep.status)) return false;
  if (can({ role: actor.role }, "edit_bible")) return true;
  return can({ role: actor.role }, "write_scripts") && (ep.assignee_id === null || ep.assignee_id === actor.userId);
}

export function assertEditable(actor: Actor, ep: Episode) {
  if ((LOCKED_STATUSES as readonly string[]).includes(ep.status)) {
    throw new AppError("CONFLICT", "This episode is approved and read-only. Reopen it to edit.");
  }
  if (!canEdit(actor, ep)) throw new AppError("FORBIDDEN", "You can't edit this episode");
}

export function lockHeldByOther(ep: Episode, userId: string, now = Date.now()) {
  return !!ep.edit_lock_user && ep.edit_lock_user !== userId && !!ep.edit_lock_at && now - ep.edit_lock_at.getTime() < LOCK_TTL_MS;
}

// ---------------------------------------------------------------------------
// Read model
// ---------------------------------------------------------------------------

export async function editorData(workspaceId: string, episodeId: string, database: DB = defaultDb()) {
  const ep = await episodeInWorkspace(workspaceId, episodeId, database);
  const s = await getSeries(workspaceId, ep.series_id, database);
  const [ws] = await database.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const [current] = ep.current_version_id
    ? await database.select().from(scriptVersions).where(eq(scriptVersions.id, ep.current_version_id))
    : await database.select().from(scriptVersions).where(eq(scriptVersions.episode_id, ep.id)).orderBy(desc(scriptVersions.version_no)).limit(1);
  const chars = await database
    .select({ id: charactersTable.id, name: charactersTable.name_roman, name_native: charactersTable.name_native, archetype: charactersTable.archetype })
    .from(charactersTable)
    .where(eq(charactersTable.series_id, s.id))
    .orderBy(asc(charactersTable.sort));
  const glossary = await database
    .select({ term_native: glossaryTerms.term_native, term_roman: glossaryTerms.term_roman, kind: glossaryTerms.kind })
    .from(glossaryTerms)
    .where(eq(glossaryTerms.series_id, s.id));
  const beat = beatSchema.safeParse(ep.beat);
  const lastAi = await lastAiVersion(database, ep.id);
  return {
    episode: ep,
    series: s,
    version: current ?? null,
    lastAiVersionId: lastAi?.id ?? null,
    lastAiBlocks: lastAi ? (lastAi.content as ScriptContent).blocks : null,
    beat: beat.success ? beat.data : null,
    characters: chars,
    glossary,
    cps: charsPerSecond(s.language, ws?.settings?.speech_rates),
    script: scriptForSeries(s.language, s.script_system),
  };
}

async function lastAiVersion(database: DB, episodeId: string) {
  const [row] = await database
    .select()
    .from(scriptVersions)
    .where(and(eq(scriptVersions.episode_id, episodeId), eq(scriptVersions.source, "ai")))
    .orderBy(desc(scriptVersions.version_no))
    .limit(1);
  return row ?? null;
}

export async function listVersions(workspaceId: string, episodeId: string, database: DB = defaultDb()) {
  const ep = await episodeInWorkspace(workspaceId, episodeId, database);
  return database
    .select({
      id: scriptVersions.id,
      version_no: scriptVersions.version_no,
      source: scriptVersions.source,
      ai_share_pct: scriptVersions.ai_share_pct,
      label: scriptVersions.label,
      author_id: scriptVersions.author_id,
      created_at: scriptVersions.created_at,
      est_total_ms: sql<number | null>`(${scriptVersions.content}->>'est_total_ms')::int`,
    })
    .from(scriptVersions)
    .where(eq(scriptVersions.episode_id, ep.id))
    .orderBy(desc(scriptVersions.version_no));
}

export async function getVersion(workspaceId: string, episodeId: string, versionId: string, database: DB = defaultDb()) {
  const ep = await episodeInWorkspace(workspaceId, episodeId, database);
  if (!/^[0-9a-f-]{36}$/i.test(versionId)) throw new AppError("NOT_FOUND", "Version not found");
  const [v] = await database
    .select()
    .from(scriptVersions)
    .where(and(eq(scriptVersions.id, versionId), eq(scriptVersions.episode_id, ep.id)));
  if (!v) throw new AppError("NOT_FOUND", "Version not found");
  return v;
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

async function contentFor(database: DB, workspaceId: string, ep: Episode, blocks: Block[]): Promise<ScriptContent> {
  const s = await getSeries(workspaceId, ep.series_id, database);
  const [ws] = await database.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const est = estimate(blocks, charsPerSecond(s.language, ws?.settings?.speech_rates));
  return { blocks: est.blocks, language: s.language, script: scriptForSeries(s.language, s.script_system), est_total_ms: est.total };
}

/** "Save version": a human (or mixed) version with ai_share_pct against the last AI version. */
export async function saveHumanVersion(actor: Actor, episodeId: string, raw: unknown, database: DB = defaultDb()) {
  const input = saveVersionInput.parse(raw);
  const ep = await episodeInWorkspace(actor.workspaceId, episodeId, database);
  assertEditable(actor, ep);
  if (lockHeldByOther(ep, actor.userId)) throw new AppError("CONFLICT", "Someone else is editing this episode. Take over editing first.");
  if (!input.force && input.base_version_id !== undefined && (input.base_version_id ?? null) !== (ep.current_version_id ?? null)) {
    throw new AppError("CONFLICT", "A newer version was saved since you opened this episode. Reload or save anyway.");
  }
  const content = await contentFor(database, actor.workspaceId, ep, input.blocks);
  const ai = await lastAiVersion(database, ep.id);
  const pct = aiSharePct(ai ? (ai.content as ScriptContent).blocks : null, content.blocks);
  const saved = await saveVersion(database, {
    episodeId: ep.id,
    content,
    authorId: actor.userId,
    source: pct === 0 ? "human" : "mixed",
    aiSharePct: pct,
    label: input.label,
    metadata: { base_version_id: input.base_version_id ?? null, ai_base_version_id: ai?.id ?? null },
  });
  if (ep.status === "planned" || ep.status === "drafting") await database.update(episodes).set({ status: "draft" }).where(eq(episodes.id, ep.id));
  await audit(
    { workspaceId: actor.workspaceId, actorId: actor.userId, action: "script.version_saved", target: { type: "episode", id: ep.id }, payload: { version_no: saved.version_no, ai_share_pct: pct } },
    database,
  );
  return saved;
}

export async function labelVersion(actor: Actor, episodeId: string, versionId: string, raw: unknown, database: DB = defaultDb()) {
  const { label } = labelVersionInput.parse(raw);
  if (!can({ role: actor.role }, "write_scripts")) throw new AppError("FORBIDDEN", "You can't label versions");
  const v = await getVersion(actor.workspaceId, episodeId, versionId, database);
  await database.update(scriptVersions).set({ label: label || null }).where(eq(scriptVersions.id, v.id));
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "script.version_labeled", target: { type: "script_version", id: v.id }, payload: { label } }, database);
}

/** Restore = a new version with the old content. History is never deleted. */
export async function restoreVersion(actor: Actor, episodeId: string, versionId: string, database: DB = defaultDb()) {
  const ep = await episodeInWorkspace(actor.workspaceId, episodeId, database);
  assertEditable(actor, ep);
  if (lockHeldByOther(ep, actor.userId)) throw new AppError("CONFLICT", "Someone else is editing this episode");
  const old = await getVersion(actor.workspaceId, episodeId, versionId, database);
  const content = old.content as ScriptContent;
  const ai = await lastAiVersion(database, ep.id);
  const pct = old.source === "ai" ? 100 : aiSharePct(ai ? (ai.content as ScriptContent).blocks : null, content.blocks);
  const saved = await saveVersion(database, {
    episodeId: ep.id,
    content,
    authorId: actor.userId,
    source: old.source === "ai" ? "mixed" : pct === 0 ? "human" : "mixed",
    aiSharePct: pct,
    label: `Restored from v${old.version_no}`,
    metadata: { restored_from: old.id },
  });
  await audit(
    { workspaceId: actor.workspaceId, actorId: actor.userId, action: "script.version_restored", target: { type: "episode", id: ep.id }, payload: { from: old.version_no, to: saved.version_no } },
    database,
  );
  return saved;
}

// ---------------------------------------------------------------------------
// Soft edit lock (presence itself is Supabase Realtime, client side)
// ---------------------------------------------------------------------------

export async function acquireLock(actor: Actor, episodeId: string, raw: unknown, database: DB = defaultDb()) {
  const { takeover } = lockInput.parse(raw ?? {});
  const ep = await episodeInWorkspace(actor.workspaceId, episodeId, database);
  if (!canEdit(actor, ep)) throw new AppError("FORBIDDEN", "You can't edit this episode");
  const cutoff = new Date(Date.now() - LOCK_TTL_MS);
  const [row] = await database
    .update(episodes)
    .set({ edit_lock_user: actor.userId, edit_lock_at: new Date() })
    .where(
      and(
        eq(episodes.id, ep.id),
        takeover ? sql`true` : sql`(${episodes.edit_lock_user} is null or ${episodes.edit_lock_user} = ${actor.userId} or ${episodes.edit_lock_at} < ${cutoff.toISOString()})`,
      ),
    )
    .returning({ id: episodes.id });
  if (!row) {
    throw new AppError("CONFLICT", "Someone else is editing this episode", 409);
  }
  if (takeover && ep.edit_lock_user && ep.edit_lock_user !== actor.userId) {
    await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "script.lock_takeover", target: { type: "episode", id: ep.id }, payload: { from: ep.edit_lock_user } }, database);
  }
  return { holder: actor.userId, ttl_ms: LOCK_TTL_MS };
}

export async function releaseLock(actor: Actor, episodeId: string, database: DB = defaultDb()) {
  const ep = await episodeInWorkspace(actor.workspaceId, episodeId, database);
  await database
    .update(episodes)
    .set({ edit_lock_user: null, edit_lock_at: null })
    .where(and(eq(episodes.id, ep.id), eq(episodes.edit_lock_user, actor.userId)));
}

export async function lockState(workspaceId: string, episodeId: string, database: DB = defaultDb()) {
  const ep = await episodeInWorkspace(workspaceId, episodeId, database);
  const fresh = !!ep.edit_lock_at && Date.now() - ep.edit_lock_at.getTime() < LOCK_TTL_MS;
  return { holder: fresh ? ep.edit_lock_user : null };
}

// ---------------------------------------------------------------------------
// AI selection rewrite (short, synchronous: one small model call)
// ---------------------------------------------------------------------------

export async function rewriteSelection(actor: Actor, episodeId: string, raw: unknown, deps: { gateway: Pick<Gateway, "generateStructured" | "embed">; database?: DB }) {
  const database = deps.database ?? defaultDb();
  const input = rewriteSelectionInput.parse(raw);
  const ep = await episodeInWorkspace(actor.workspaceId, episodeId, database);
  assertEditable(actor, ep);
  const s = await getSeries(actor.workspaceId, ep.series_id, database);
  const wanted = new Set(input.block_ids);
  const selection = input.blocks.filter((b) => wanted.has(b.id));
  if (selection.length === 0) throw new AppError("BAD_REQUEST", "Select some lines first");
  const glossaryRows = await database.select().from(glossaryTerms).where(eq(glossaryTerms.series_id, s.id));
  const glossary = glossaryRows.length ? glossaryRows.map((g) => g.term_native).join("; ") : "none";
  const instruction = input.preset ? REWRITE_PRESETS[input.preset] : input.instruction!;
  const out = await call(
    deps.gateway,
    "script.rewrite_selection",
    { ...scriptVars(s, glossary), instruction, blocks_json: JSON.stringify(selection) },
    selectionOutputSchema,
    { workspaceId: actor.workspaceId, userId: actor.userId, language: s.language },
    3000,
  );
  // Keep the selection's ids where the model kept them; new blocks get fresh ids client-side.
  const suggestion = out.blocks.map((b, i) => ({ ...b, id: b.id && wanted.has(b.id) ? b.id : `s${Date.now().toString(36)}${i}` }));
  return { suggestion: suggestion as Block[], instruction };
}

// ---------------------------------------------------------------------------
// Comments and notifications
// ---------------------------------------------------------------------------

export async function listComments(workspaceId: string, episodeId: string, database: DB = defaultDb()) {
  const ep = await episodeInWorkspace(workspaceId, episodeId, database);
  const rows = await database.execute<{
    id: string;
    block_id: string | null;
    quote: string | null;
    body: string;
    author_id: string | null;
    author_email: string | null;
    guest: { name: string; email: string } | null;
    parent_id: string | null;
    resolved_at: string | null;
    created_at: string;
    version_id: string | null;
  }>(sql`
    select c.id, c.block_id, c.quote, c.body, c.author_id, u.email as author_email, c.guest, c.parent_id,
           c.resolved_at, c.created_at, c.version_id
    from comments c left join auth.users u on u.id = c.author_id
    where c.episode_id = ${ep.id}
    order by c.created_at asc`);
  return Array.from(rows);
}

async function notify(database: DB, workspaceId: string, userIds: string[], kind: string, payload: Record<string, unknown>) {
  const unique = [...new Set(userIds)];
  if (!unique.length) return;
  await database.insert(notifications).values(unique.map((user_id) => ({ workspace_id: workspaceId, user_id, kind, payload })));
}

async function membersWith(database: DB, workspaceId: string, roles: Role[]) {
  const rows = await database
    .select({ user_id: members.user_id })
    .from(members)
    .where(and(eq(members.workspace_id, workspaceId), inArray(members.role, roles)));
  return rows.map((r) => r.user_id);
}

export async function addComment(actor: Actor, episodeId: string, raw: unknown, database: DB = defaultDb()) {
  const input = commentInput.parse(raw);
  if (!can({ role: actor.role }, "comment")) throw new AppError("FORBIDDEN", "You can't comment here");
  const ep = await episodeInWorkspace(actor.workspaceId, episodeId, database);
  if (input.parent_id) {
    const [parent] = await database.select({ id: comments.id }).from(comments).where(and(eq(comments.id, input.parent_id), eq(comments.episode_id, ep.id)));
    if (!parent) throw new AppError("NOT_FOUND", "Comment not found");
  }
  const [row] = await database
    .insert(comments)
    .values({
      workspace_id: actor.workspaceId,
      episode_id: ep.id,
      version_id: ep.current_version_id,
      block_id: input.block_id ?? null,
      quote: input.quote ?? null,
      author_id: actor.userId,
      body: input.body,
      parent_id: input.parent_id ?? null,
    })
    .returning();
  if (input.mentions?.length) {
    const valid = await database
      .select({ user_id: members.user_id })
      .from(members)
      .where(and(eq(members.workspace_id, actor.workspaceId), inArray(members.user_id, input.mentions)));
    await notify(
      database,
      actor.workspaceId,
      valid.map((v) => v.user_id).filter((u) => u !== actor.userId),
      "mention",
      { episode_id: ep.id, series_id: ep.series_id, number: ep.number, comment_id: row.id, by: actor.userId, excerpt: input.body.slice(0, 140) },
    );
  }
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "comment.created", target: { type: "comment", id: row.id }, payload: { episode_id: ep.id } }, database);
  return row;
}

export async function resolveComment(actor: Actor, episodeId: string, commentId: string, raw: unknown, database: DB = defaultDb()) {
  const { resolved } = resolveCommentInput.parse(raw);
  if (!can({ role: actor.role }, "comment")) throw new AppError("FORBIDDEN", "You can't resolve comments");
  const ep = await episodeInWorkspace(actor.workspaceId, episodeId, database);
  if (!/^[0-9a-f-]{36}$/i.test(commentId)) throw new AppError("NOT_FOUND", "Comment not found");
  const [row] = await database
    .update(comments)
    .set({ resolved_at: resolved ? new Date() : null })
    .where(and(eq(comments.id, commentId), eq(comments.episode_id, ep.id)))
    .returning({ id: comments.id });
  if (!row) throw new AppError("NOT_FOUND", "Comment not found");
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: resolved ? "comment.resolved" : "comment.reopened", target: { type: "comment", id: row.id } }, database);
}

export async function listNotifications(workspaceId: string, userId: string, database: DB = defaultDb()) {
  return database
    .select()
    .from(notifications)
    .where(and(eq(notifications.workspace_id, workspaceId), eq(notifications.user_id, userId)))
    .orderBy(desc(notifications.created_at))
    .limit(50);
}

export async function markNotificationsRead(workspaceId: string, userId: string, raw: unknown, database: DB = defaultDb()) {
  const { ids, all } = markReadInput.parse(raw);
  const scope = and(eq(notifications.workspace_id, workspaceId), eq(notifications.user_id, userId), isNull(notifications.read_at));
  if (all) await database.update(notifications).set({ read_at: new Date() }).where(scope);
  else if (ids?.length) await database.update(notifications).set({ read_at: new Date() }).where(and(scope, inArray(notifications.id, ids)));
}

// ---------------------------------------------------------------------------
// Workflow: draft -> in_review -> approved (-> reopened to draft)
// ---------------------------------------------------------------------------

export async function transition(actor: Actor, episodeId: string, raw: unknown, database: DB = defaultDb()) {
  const input = workflowInput.parse(raw);
  const ep = await episodeInWorkspace(actor.workspaceId, episodeId, database);
  const approver = can({ role: actor.role }, "approve_episode");
  const base = { episode_id: ep.id, series_id: ep.series_id, number: ep.number, by: actor.userId };
  let next: Episode["status"];
  let versionId = ep.current_version_id;
  switch (input.action) {
    case "submit": {
      if (!canEdit(actor, ep)) throw new AppError("FORBIDDEN", "You can't submit this episode");
      if (ep.status !== "draft") throw new AppError("CONFLICT", "Only drafts can be submitted for review");
      if (!ep.current_version_id) throw new AppError("CONFLICT", "Save a version first");
      next = "in_review";
      await notify(database, actor.workspaceId, (await membersWith(database, actor.workspaceId, ["head_writer"])).filter((u) => u !== actor.userId), "review_requested", base);
      break;
    }
    case "approve": {
      if (!approver) throw new AppError("FORBIDDEN", "Only head writers can approve");
      if (ep.status !== "in_review" && ep.status !== "draft") throw new AppError("CONFLICT", "This episode can't be approved from its current status");
      if (input.version_id) versionId = (await getVersion(actor.workspaceId, ep.id, input.version_id, database)).id;
      else {
        const [latest] = await database.select({ id: scriptVersions.id }).from(scriptVersions).where(eq(scriptVersions.episode_id, ep.id)).orderBy(desc(scriptVersions.version_no)).limit(1);
        versionId = latest?.id ?? null;
      }
      if (!versionId) throw new AppError("CONFLICT", "There is no version to approve");
      next = "approved";
      if (ep.assignee_id && ep.assignee_id !== actor.userId) await notify(database, actor.workspaceId, [ep.assignee_id], "approved", base);
      break;
    }
    case "request_changes": {
      if (!approver) throw new AppError("FORBIDDEN", "Only head writers can request changes");
      if (ep.status !== "in_review") throw new AppError("CONFLICT", "Only episodes in review can be sent back");
      if (!input.comment) throw new AppError("BAD_REQUEST", "Say what needs to change");
      await database.insert(comments).values({ workspace_id: actor.workspaceId, episode_id: ep.id, version_id: ep.current_version_id, author_id: actor.userId, body: input.comment });
      next = "draft";
      if (ep.assignee_id && ep.assignee_id !== actor.userId) await notify(database, actor.workspaceId, [ep.assignee_id], "changes_requested", { ...base, excerpt: input.comment.slice(0, 140) });
      break;
    }
    case "reopen": {
      if (!approver) throw new AppError("FORBIDDEN", "Only head writers can reopen");
      if (ep.status !== "approved") throw new AppError("CONFLICT", "Only approved episodes can be reopened");
      next = "draft";
      break;
    }
  }
  await database.update(episodes).set({ status: next, current_version_id: versionId }).where(eq(episodes.id, ep.id));
  await audit(
    { workspaceId: actor.workspaceId, actorId: actor.userId, action: `episode.${input.action}`, target: { type: "episode", id: ep.id }, payload: { from: ep.status, to: next, version_id: versionId } },
    database,
  );
  if (input.action === "approve") {
    const [stats] = await database
      .select({
        revisions: sql<number>`(select count(*) from audit_log a where a.target_type = 'episode' and a.target_id = ${ep.id}::text and a.action = 'episode.request_changes')`.mapWith(Number),
        ai_share: sql<number | null>`(select ai_share_pct from script_versions where id = ${versionId})`,
      })
      .from(episodes)
      .where(eq(episodes.id, ep.id));
    track("episode_approved", { userId: actor.userId, workspaceId: actor.workspaceId, props: { revision_count: stats?.revisions ?? 0, ai_share_pct: stats?.ai_share == null ? null : Number(stats.ai_share), number: ep.number } });
  }
  return { status: next, current_version_id: versionId };
}

// ---------------------------------------------------------------------------
// Client review links
// ---------------------------------------------------------------------------

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export async function createReviewLink(actor: Actor, seriesId: string, raw: unknown, database: DB = defaultDb()) {
  const input = reviewLinkInput.parse(raw);
  if (!can({ role: actor.role }, "approve_episode")) throw new AppError("FORBIDDEN", "Only head writers can share review links");
  await assertFeature(actor.workspaceId, "review_links", database);
  const s = await getSeries(actor.workspaceId, seriesId, database);
  const eps = await database.select({ id: episodes.id }).from(episodes).where(and(eq(episodes.series_id, s.id), inArray(episodes.id, input.episodes)));
  if (eps.length !== new Set(input.episodes).size) throw new AppError("NOT_FOUND", "Some episodes were not found");
  const token = randomBytes(24).toString("base64url");
  const expires = new Date(Date.now() + input.expires_in_days * 86_400_000);
  const [row] = await database
    .insert(reviewLinks)
    .values({ workspace_id: actor.workspaceId, series_id: s.id, token_hash: hashToken(token), episode_ids: eps.map((e) => e.id), expires_at: expires, created_by: actor.userId })
    .returning();
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "review_link.created", target: { type: "review_link", id: row.id }, payload: { episodes: eps.length, expires_at: expires.toISOString() } }, database);
  return { id: row.id, token, path: `/r/${token}`, expires_at: expires };
}

export async function listReviewLinks(workspaceId: string, seriesId: string, database: DB = defaultDb()) {
  const s = await getSeries(workspaceId, seriesId, database);
  return database
    .select({ id: reviewLinks.id, episode_ids: reviewLinks.episode_ids, expires_at: reviewLinks.expires_at, revoked_at: reviewLinks.revoked_at, created_at: reviewLinks.created_at })
    .from(reviewLinks)
    .where(eq(reviewLinks.series_id, s.id))
    .orderBy(desc(reviewLinks.created_at));
}

export async function revokeReviewLink(actor: Actor, seriesId: string, linkId: string, database: DB = defaultDb()) {
  if (!can({ role: actor.role }, "approve_episode")) throw new AppError("FORBIDDEN", "Only head writers can revoke review links");
  const s = await getSeries(actor.workspaceId, seriesId, database);
  if (!/^[0-9a-f-]{36}$/i.test(linkId)) throw new AppError("NOT_FOUND", "Link not found");
  const [row] = await database.update(reviewLinks).set({ revoked_at: new Date() }).where(and(eq(reviewLinks.id, linkId), eq(reviewLinks.series_id, s.id))).returning({ id: reviewLinks.id });
  if (!row) throw new AppError("NOT_FOUND", "Link not found");
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "review_link.revoked", target: { type: "review_link", id: row.id } }, database);
}

/** Resolve a public token. Expired or revoked links answer 410. */
export async function resolveReviewLink(token: string, database: DB = defaultDb()) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new AppError("NOT_FOUND", "Review link not found");
  const [link] = await database.select().from(reviewLinks).where(eq(reviewLinks.token_hash, hashToken(token)));
  if (!link) throw new AppError("NOT_FOUND", "Review link not found");
  if (link.revoked_at || link.expires_at.getTime() <= Date.now()) throw new AppError("NOT_FOUND", "This review link has expired", 410);
  return link;
}

/** Approved episodes of a review link, with their approved script. */
export async function reviewPack(token: string, database: DB = defaultDb()) {
  const link = await resolveReviewLink(token, database);
  const [s] = await database.select().from(seriesTable).where(eq(seriesTable.id, link.series_id));
  const rows = await database
    .select({ id: episodes.id, number: episodes.number, title: episodes.title, content: scriptVersions.content, version_no: scriptVersions.version_no })
    .from(episodes)
    .innerJoin(scriptVersions, eq(scriptVersions.id, episodes.current_version_id))
    .where(and(inArray(episodes.id, link.episode_ids), eq(episodes.status, "approved")))
    .orderBy(asc(episodes.number));
  return {
    series: { title: seriesDisplayTitle(s), language: s.language },
    expires_at: link.expires_at,
    episodes: rows.map((r) => ({ ...r, content: r.content as ScriptContent })),
  };
}

export async function guestComment(token: string, raw: unknown, database: DB = defaultDb()) {
  const input = guestCommentInput.parse(raw);
  const link = await resolveReviewLink(token, database);
  if (!link.episode_ids.includes(input.episode_id)) throw new AppError("NOT_FOUND", "Episode not found");
  const [ep] = await database.select().from(episodes).where(eq(episodes.id, input.episode_id));
  if (!ep || ep.status !== "approved") throw new AppError("NOT_FOUND", "Episode not found");
  const [row] = await database
    .insert(comments)
    .values({
      workspace_id: link.workspace_id,
      episode_id: ep.id,
      version_id: ep.current_version_id,
      block_id: input.block_id ?? null,
      quote: input.quote ?? null,
      author_id: null,
      guest: { name: input.name, email: input.email, review_link_id: link.id },
      body: input.body,
    })
    .returning();
  await notify(database, link.workspace_id, await membersWith(database, link.workspace_id, ["head_writer", "owner"]), "guest_comment", {
    episode_id: ep.id,
    series_id: ep.series_id,
    number: ep.number,
    comment_id: row.id,
    guest: input.name,
    excerpt: input.body.slice(0, 140),
  });
  await audit({ workspaceId: link.workspace_id, actorId: null, action: "comment.guest_created", target: { type: "comment", id: row.id }, payload: { review_link_id: link.id } }, database);
  return row;
}
