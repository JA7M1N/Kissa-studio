import "server-only";
import { positionNote } from "@/lib/hookcheck";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, lte, ne, sql } from "drizzle-orm";
import type { z } from "zod";
import { episodes, evaluations, llmCalls, scriptVersions, series as seriesTable } from "@/db/schema";
import { can } from "@/lib/authz";
import { agreement, CURRENT_RUBRIC, DIMENSION_KEYS, overallScore, type DimensionKey } from "@/lib/eval/rubric";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import { beatSchema, type StoredScore } from "@/lib/schemas/beats";
import {
  commentActionInput,
  episodeEvalSchema,
  hookcheckSchema,
  humanScoresInput,
  seriesEvalSchema,
  type EpisodeEval,
  type HookCheck,
  type SeriesEval,
  type StoredLineComment,
} from "@/lib/schemas/eval";
import type { Block, ScriptContent } from "@/lib/schemas/script";
import { aiSharePct } from "@/lib/script/diff";
import { audit } from "./audit";
import { episodeInWorkspace } from "./beats";
import { bibleSummary, getBible, sectionsOf } from "./bible";
import { db as defaultDb, type DB } from "./db";
import { assertEditable, lockHeldByOther, type Actor } from "./editor";
import { AppError } from "./errors";
import type { Gateway } from "./llm/gateway";
import { prompts as defaultPrompts } from "./llm/promptRegistry";
import type { FeatureKey, ProviderId } from "./llm/types";
import { saveVersion, scriptVars } from "./scripts";
import { getSeries } from "./series";

type GW = Pick<Gateway, "generateStructured">;
export interface EvalDeps {
  gateway: GW;
  database?: DB;
  onProgress?: (pct: number) => Promise<void> | void;
}

export interface EpisodeEvalScores {
  dimensions: EpisodeEval["scores"];
  top_3_fixes: string[];
  version_id: string;
  drafted_by: ProviderId | null;
}

async function structured<T>(
  gw: GW,
  feature: FeatureKey,
  vars: Record<string, unknown>,
  schema: z.ZodType<T>,
  ctx: { workspaceId: string; userId?: string; language?: string; avoid?: ProviderId[] },
  maxTokens: number,
) {
  const p = defaultPrompts().render(feature, vars);
  const { data, raw } = await gw.generateStructured(
    {
      feature,
      system: p.system,
      messages: [{ role: "user", content: p.user }],
      maxTokens,
      temperature: 0.2,
      jsonMode: true,
      language: ctx.language,
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      promptId: p.id,
      promptVersion: p.version,
      avoidProviders: ctx.avoid,
    },
    schema,
  );
  return { data, model: `${raw.provider}:${raw.model}`, provider: raw.provider };
}

/**
 * Which provider drafted the episode: the last AI version's 'script.draft' call. One second of
 * slack: version timestamps can be set with millisecond precision while llm_calls has microseconds.
 */
export async function draftedBy(database: DB, workspaceId: string, episodeId: string): Promise<ProviderId | null> {
  const [ai] = await database
    .select({ created_at: scriptVersions.created_at })
    .from(scriptVersions)
    .where(and(eq(scriptVersions.episode_id, episodeId), eq(scriptVersions.source, "ai")))
    .orderBy(desc(scriptVersions.version_no))
    .limit(1);
  if (!ai) return null;
  const [c] = await database
    .select({ provider: llmCalls.provider })
    .from(llmCalls)
    .where(and(eq(llmCalls.workspace_id, workspaceId), eq(llmCalls.feature, "script.draft"), eq(llmCalls.status, "ok"), lte(llmCalls.created_at, new Date(ai.created_at.getTime() + 1000))))
    .orderBy(desc(llmCalls.created_at))
    .limit(1);
  return (c?.provider as ProviderId | undefined) ?? null;
}

// ---------------------------------------------------------------------------
// Episode evaluation (job 'eval.episode')
// ---------------------------------------------------------------------------

export interface EvalEpisodeJob {
  workspaceId: string;
  userId: string;
  episodeId: string;
  versionId?: string;
}

export async function evaluateEpisode(data: EvalEpisodeJob, deps: EvalDeps) {
  const database = deps.database ?? defaultDb();
  const ep = await episodeInWorkspace(data.workspaceId, data.episodeId, database);
  const s = await getSeries(data.workspaceId, ep.series_id, database);
  const versionId = data.versionId ?? ep.current_version_id;
  const [version] = versionId
    ? await database.select().from(scriptVersions).where(and(eq(scriptVersions.id, versionId), eq(scriptVersions.episode_id, ep.id)))
    : await database.select().from(scriptVersions).where(eq(scriptVersions.episode_id, ep.id)).orderBy(desc(scriptVersions.version_no)).limit(1);
  if (!version) throw new AppError("CONFLICT", "There is no script to evaluate yet");
  const content = version.content as ScriptContent;
  await deps.onProgress?.(10);
  const [prev] = await database
    .select({ summary: episodes.summary })
    .from(episodes)
    .where(and(eq(episodes.series_id, s.id), eq(episodes.number, ep.number - 1)));
  const beat = beatSchema.safeParse(ep.beat);
  const drafter = await draftedBy(database, data.workspaceId, ep.id);
  const vars = scriptVars(s, "");
  const out = await structured(
    deps.gateway,
    "eval.episode",
    {
      rubric_json: JSON.stringify(CURRENT_RUBRIC.dimensions),
      arc_role: beat.success ? beat.data.arc_role : "unknown",
      number: ep.number,
      total: s.format.episode_count,
      paywall_ep: s.format.paywall_episode,
      seconds_min: s.format.episode_seconds_min,
      seconds_max: s.format.episode_seconds_max,
      est_seconds: Math.round(content.est_total_ms / 1000),
      register_description: vars.register_description,
      language_label: vars.language_label,
      script_name: vars.script_name,
      content_rules: vars.content_rules,
      bible_extract: bibleSummary(sectionsOf(await getBible(s.id, database)), 4000),
      prev_summary: prev?.summary ?? (ep.number === 1 ? "This is the first episode." : "Not written yet."),
      script_json: JSON.stringify(content.blocks.map((b) => ({ ...b, est_ms: undefined }))),
    },
    episodeEvalSchema,
    { workspaceId: data.workspaceId, userId: data.userId, language: s.language, avoid: drafter ? [drafter] : undefined },
    6000,
  );
  await deps.onProgress?.(90);
  const blockIds = new Set(content.blocks.map((b) => b.id));
  const comments: StoredLineComment[] = out.data.line_comments
    .filter((c) => blockIds.has(c.block_id))
    .map((c) => ({ ...c, id: randomUUID().slice(0, 8), status: "open" as const }));
  const scores: EpisodeEvalScores = { dimensions: out.data.scores, top_3_fixes: out.data.top_3_fixes, version_id: version.id, drafted_by: drafter };
  const [row] = await database
    .insert(evaluations)
    .values({
      workspace_id: data.workspaceId,
      target_type: "episode",
      target_id: ep.id,
      rubric_version: CURRENT_RUBRIC.version,
      scores,
      comments,
      overall: String(overallScore(out.data.scores)),
      model: out.model,
    })
    .returning();
  await audit(
    { workspaceId: data.workspaceId, actorId: data.userId, action: "eval.episode", target: { type: "episode", id: ep.id }, payload: { evaluation_id: row.id, overall: row.overall, model: out.model, drafted_by: drafter } },
    database,
  );
  await deps.onProgress?.(100);
  return { evaluation_id: row.id, overall: Number(row.overall), model: out.model };
}

export async function latestEpisodeEvaluation(workspaceId: string, episodeId: string, database: DB = defaultDb()) {
  const ep = await episodeInWorkspace(workspaceId, episodeId, database);
  const [row] = await database
    .select()
    .from(evaluations)
    .where(and(eq(evaluations.workspace_id, workspaceId), eq(evaluations.target_type, "episode"), eq(evaluations.target_id, ep.id), ne(evaluations.model, "human")))
    .orderBy(desc(evaluations.created_at))
    .limit(1);
  return row ? { ...row, scores: row.scores as EpisodeEvalScores, comments: row.comments as StoredLineComment[], overall: Number(row.overall) } : null;
}

/** Accept (apply suggested_text as a new 'mixed' version) or dismiss a line comment. */
export async function actOnLineComment(actor: Actor, episodeId: string, evaluationId: string, commentId: string, raw: unknown, database: DB = defaultDb()) {
  const { action } = commentActionInput.parse(raw);
  const ep = await episodeInWorkspace(actor.workspaceId, episodeId, database);
  if (!/^[0-9a-f-]{36}$/i.test(evaluationId)) throw new AppError("NOT_FOUND", "Evaluation not found");
  const [ev] = await database
    .select()
    .from(evaluations)
    .where(and(eq(evaluations.id, evaluationId), eq(evaluations.target_id, ep.id), eq(evaluations.workspace_id, actor.workspaceId)));
  if (!ev) throw new AppError("NOT_FOUND", "Evaluation not found");
  const comments = ev.comments as StoredLineComment[];
  const c = comments.find((x) => x.id === commentId);
  if (!c) throw new AppError("NOT_FOUND", "Comment not found");
  if (c.status !== "open") throw new AppError("CONFLICT", "This comment was already handled");
  let version: { id: string; version_no: number } | null = null;
  if (action === "accept") {
    assertEditable(actor, ep);
    if (lockHeldByOther(ep, actor.userId)) throw new AppError("CONFLICT", "Someone else is editing this episode");
    if (!c.suggested_text) throw new AppError("BAD_REQUEST", "This comment has no suggested text");
    const [cur] = ep.current_version_id
      ? await database.select().from(scriptVersions).where(eq(scriptVersions.id, ep.current_version_id))
      : await database.select().from(scriptVersions).where(eq(scriptVersions.episode_id, ep.id)).orderBy(desc(scriptVersions.version_no)).limit(1);
    if (!cur) throw new AppError("CONFLICT", "There is no script to change");
    const content = cur.content as ScriptContent;
    const target = content.blocks.find((b) => b.id === c.block_id);
    if (!target || !("text" in target)) throw new AppError("CONFLICT", "That line is no longer in the script");
    const blocks = content.blocks.map((b) => (b.id === c.block_id && "text" in b ? ({ ...b, text: c.suggested_text! } as Block) : b));
    const [ai] = await database
      .select({ content: scriptVersions.content })
      .from(scriptVersions)
      .where(and(eq(scriptVersions.episode_id, ep.id), eq(scriptVersions.source, "ai")))
      .orderBy(desc(scriptVersions.version_no))
      .limit(1);
    const pct = aiSharePct(ai ? (ai.content as ScriptContent).blocks : null, blocks);
    const saved = await saveVersion(database, {
      episodeId: ep.id,
      content: { ...content, blocks },
      authorId: actor.userId,
      source: "mixed",
      aiSharePct: pct,
      metadata: { from_evaluation: ev.id, comment_id: c.id },
    });
    version = { id: saved.id, version_no: saved.version_no };
  }
  const next = comments.map((x) => (x.id === commentId ? { ...x, status: action === "accept" ? ("accepted" as const) : ("dismissed" as const) } : x));
  await database.update(evaluations).set({ comments: next }).where(eq(evaluations.id, ev.id));
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: `eval.comment_${action}ed`, target: { type: "evaluation", id: ev.id }, payload: { comment_id: c.id, version_id: version?.id ?? null } }, database);
  return { version };
}

// ---------------------------------------------------------------------------
// Series evaluation (job 'eval.series')
// ---------------------------------------------------------------------------

export interface EvalSeriesJob {
  workspaceId: string;
  userId: string;
  seriesId: string;
}

export async function evaluateSeries(data: EvalSeriesJob, deps: EvalDeps) {
  const database = deps.database ?? defaultDb();
  const s = await getSeries(data.workspaceId, data.seriesId, database);
  const rows = await database.select().from(episodes).where(eq(episodes.series_id, s.id)).orderBy(asc(episodes.number));
  if (!rows.some((r) => beatSchema.safeParse(r.beat).success)) throw new AppError("CONFLICT", "Plan the beats before running a series evaluation");
  const bible = sectionsOf(await getBible(s.id, database));
  await deps.onProgress?.(10);
  const eps = rows.map((r) => {
    const b = beatSchema.safeParse(r.beat);
    const sc = r.scores as Partial<StoredScore>;
    return {
      number: r.number,
      arc_role: b.success ? b.data.arc_role : null,
      hook: b.success ? b.data.hook.text : null,
      cliffhanger: b.success ? b.data.cliffhanger.text : null,
      tension: b.success ? b.data.tension : null,
      scores: typeof sc.hook_score === "number" ? { hook: sc.hook_score, cliffhanger: sc.cliffhanger_score, novelty: sc.novelty_score } : null,
      summary: r.summary,
    };
  });
  const out = await structured(
    deps.gateway,
    "eval.series",
    {
      episode_count: rows.length,
      seconds_min: s.format.episode_seconds_min,
      seconds_max: s.format.episode_seconds_max,
      free_episodes: s.format.free_episodes,
      paywall_ep: s.format.paywall_episode,
      genre: s.genre ?? "unspecified",
      language_label: LANGUAGE_LABELS[s.language] ?? s.language,
      premise: bible.premise?.premise ?? s.concept ?? s.logline ?? "",
      episodes_json: JSON.stringify(eps),
    },
    seriesEvalSchema,
    { workspaceId: data.workspaceId, userId: data.userId, language: s.language },
    4000,
  );
  const [row] = await database
    .insert(evaluations)
    .values({ workspace_id: data.workspaceId, target_type: "series", target_id: s.id, rubric_version: CURRENT_RUBRIC.version, scores: out.data, comments: [], model: out.model })
    .returning();
  await audit({ workspaceId: data.workspaceId, actorId: data.userId, action: "eval.series", target: { type: "series", id: s.id }, payload: { evaluation_id: row.id, model: out.model } }, database);
  await deps.onProgress?.(100);
  return { evaluation_id: row.id };
}

export async function latestSeriesEvaluation(workspaceId: string, seriesId: string, database: DB = defaultDb()) {
  const s = await getSeries(workspaceId, seriesId, database);
  const [row] = await database
    .select()
    .from(evaluations)
    .where(and(eq(evaluations.workspace_id, workspaceId), eq(evaluations.target_type, "series"), eq(evaluations.target_id, s.id)))
    .orderBy(desc(evaluations.created_at))
    .limit(1);
  return row ? { id: row.id, created_at: row.created_at, model: row.model, result: row.scores as SeriesEval } : null;
}

// ---------------------------------------------------------------------------
// Calibration (head writer scores episodes on the same rubric)
// ---------------------------------------------------------------------------

type Dims = Partial<Record<DimensionKey, number>>;
const flatten = (scores: unknown): Dims => {
  const d = (scores as { dimensions?: Record<string, { score: number } | number> })?.dimensions ?? {};
  return Object.fromEntries(DIMENSION_KEYS.filter((k) => d[k] !== undefined).map((k) => [k, typeof d[k] === "number" ? (d[k] as number) : (d[k] as { score: number }).score]));
};

export async function calibration(workspaceId: string, database: DB = defaultDb()) {
  const rows = await database
    .select({
      id: evaluations.id,
      target_id: evaluations.target_id,
      model: evaluations.model,
      scores: evaluations.scores,
      created_at: evaluations.created_at,
      number: episodes.number,
      title: episodes.title,
      series_id: episodes.series_id,
      series_title: seriesTable.title,
      series_concept: seriesTable.concept,
    })
    .from(evaluations)
    .innerJoin(episodes, eq(episodes.id, evaluations.target_id))
    .innerJoin(seriesTable, eq(seriesTable.id, episodes.series_id))
    .where(and(eq(evaluations.workspace_id, workspaceId), eq(evaluations.target_type, "episode")))
    .orderBy(desc(evaluations.created_at));
  const byEp = new Map<string, { episode_id: string; label: string; model?: Dims; human?: Dims }>();
  for (const r of rows) {
    const e = byEp.get(r.target_id) ?? { episode_id: r.target_id, label: `${r.series_title ?? r.series_concept?.slice(0, 40) ?? "Series"} · Ep ${r.number}` };
    if (r.model === "human") e.human ??= flatten(r.scores);
    else e.model ??= flatten(r.scores);
    byEp.set(r.target_id, e);
  }
  const items = [...byEp.values()].filter((e) => e.model);
  const pairs = items.filter((e) => e.human).map((e) => ({ human: e.human!, model: e.model! }));
  return { items, report: agreement(pairs) };
}

export async function saveHumanScores(actor: Actor, episodeId: string, raw: unknown, database: DB = defaultDb()) {
  if (!can({ role: actor.role }, "edit_bible")) throw new AppError("FORBIDDEN", "Only head writers can calibrate the evaluator");
  const input = humanScoresInput.parse(raw);
  const ep = await episodeInWorkspace(actor.workspaceId, episodeId, database);
  const dimensions = Object.fromEntries(DIMENSION_KEYS.map((k) => [k, { score: input.scores[k] }]));
  const [row] = await database
    .insert(evaluations)
    .values({
      workspace_id: actor.workspaceId,
      target_type: "episode",
      target_id: ep.id,
      rubric_version: CURRENT_RUBRIC.version,
      scores: { dimensions, note: input.note ?? null, by: actor.userId },
      comments: [],
      overall: String(overallScore(input.scores)),
      model: "human",
    })
    .returning();
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "eval.human_scores", target: { type: "episode", id: ep.id }, payload: { evaluation_id: row.id } }, database);
  return row;
}

/** Episodes with a model evaluation, for the calibration form. */
export async function calibrationCandidates(workspaceId: string, database: DB = defaultDb()) {
  const ids = await database
    .selectDistinct({ id: evaluations.target_id })
    .from(evaluations)
    .where(and(eq(evaluations.workspace_id, workspaceId), eq(evaluations.target_type, "episode"), ne(evaluations.model, "human")));
  if (!ids.length) return [];
  return database
    .select({ id: episodes.id, number: episodes.number, series_id: episodes.series_id, version_id: episodes.current_version_id, plain_text: sql<string | null>`(select plain_text from script_versions v where v.id = ${episodes.current_version_id})` })
    .from(episodes)
    .where(inArray(episodes.id, ids.map((i) => i.id)))
    .orderBy(asc(episodes.number));
}

// ---------------------------------------------------------------------------
// Public Hook Checker (Prompt 18 uses it). Nothing is stored.
// ---------------------------------------------------------------------------

export async function hookCheckPublic(
  input: { text: string; language: string; episode_number?: number; paywall_episode?: number },
  deps: { gateway: GW; workspaceId: string },
): Promise<HookCheck> {
  const ep = input.episode_number ?? 1;
  const paywall = input.paywall_episode ?? 11;
  const out = await structured(
    deps.gateway,
    "hookcheck.public",
    {
      language_label: LANGUAGE_LABELS[input.language] ?? input.language,
      script_text: input.text.slice(0, 6000),
      episode_number: ep,
      paywall_label: paywall > 0 ? ` (paywall at episode ${paywall})` : " (no paywall)",
      position_note: positionNote(ep, paywall),
    },
    hookcheckSchema,
    { workspaceId: deps.workspaceId, language: input.language },
    1200,
  );
  return out.data;
}
