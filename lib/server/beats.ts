import "server-only";
import { track } from "./analytics";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";
import { characters as charactersTable, episodes, members, scriptVersions, series } from "@/db/schema";
import type { Episode } from "@/db/types";
import { runBeatRules, type RuleIssue } from "@/lib/beats/rules";
import {
  allocationSchema,
  assignInput,
  beatSchema,
  beatScoresSchema,
  fixBeatInput,
  generatedBatchSchema,
  patchBeatInput,
  paywallInput,
  reorderInput,
  type Allocation,
  type Beat,
  type BeatScore,
  type StoredScore,
} from "@/lib/schemas/beats";
import { describeContentRules, describeRegister, LANGUAGE_LABELS, type Register } from "@/lib/series-options";
import { audit } from "./audit";
import { bibleSummary, getBible, sectionsOf } from "./bible";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";
import type { Gateway } from "./llm/gateway";
import type { FeatureKey } from "./llm/types";
import { prompts as defaultPrompts } from "./llm/promptRegistry";
import { getSeries, type SeriesWithFormat } from "./series";

interface Actor {
  userId: string;
}

const GEN_BATCH = 10;
const SCORE_BATCH = 15;

type GW = Pick<Gateway, "generateStructured">;

export interface BeatDeps {
  gateway: GW;
  database?: DB;
  onProgress?: (pct: number) => Promise<void> | void;
}

interface SeriesCtx {
  s: SeriesWithFormat;
  summary: string;
  chars: { id: string; name: string }[];
  twistIds: string[];
  database: DB;
}

async function seriesCtx(workspaceId: string, seriesId: string, database: DB): Promise<SeriesCtx> {
  const s = await getSeries(workspaceId, seriesId, database);
  const sections = sectionsOf(await getBible(s.id, database));
  if (!sections.premise || !sections.characters || !sections.world_arc) {
    throw new AppError("CONFLICT", "Generate the bible (premise, characters, world & arc) before planning beats");
  }
  const chars = await database
    .select({ id: charactersTable.id, name: charactersTable.name_roman })
    .from(charactersTable)
    .where(eq(charactersTable.series_id, s.id))
    .orderBy(asc(charactersTable.sort));
  return { s, summary: bibleSummary(sections), chars, twistIds: (sections.twists ?? []).map((t) => t.id), database };
}

function commonVars(c: SeriesCtx) {
  const f = c.s.format;
  return {
    episode_count: f.episode_count,
    episode_seconds_min: f.episode_seconds_min,
    episode_seconds_max: f.episode_seconds_max,
    free_episodes: f.free_episodes,
    paywall_episode: f.paywall_episode,
    paywall_minus_one: f.paywall_episode - 1,
    midpoint_episode: Math.round(f.episode_count / 2),
    language_label: LANGUAGE_LABELS[c.s.language] ?? c.s.language,
    register_description: describeRegister(c.s.language, c.s.register as Register, c.s.script_system),
    content_rules: describeContentRules(c.s.content_rules),
    bible_summary: c.summary,
    characters_list: c.chars.map((x) => `${x.id}: ${x.name}`).join("\n"),
  };
}

async function call<T>(
  gw: GW,
  feature: FeatureKey,
  vars: Record<string, unknown>,
  schema: z.ZodType<T>,
  ctx: { workspaceId: string; userId: string; language: string },
  maxTokens: number,
): Promise<T> {
  const p = defaultPrompts().render(feature, vars);
  const { data } = await gw.generateStructured(
    {
      feature,
      system: p.system,
      messages: [{ role: "user", content: p.user }],
      maxTokens,
      temperature: feature === "beats.score" ? 0.2 : 0.8,
      jsonMode: true,
      language: ctx.language,
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      promptId: p.id,
      promptVersion: p.version,
    },
    schema,
  );
  return data;
}

/** Map names the model used instead of ids back to character ids; drop unknowns. */
export function normaliseCharacters(beat: Beat, chars: { id: string; name: string }[]): Beat {
  const ids = new Set(chars.map((c) => c.id));
  const byName = new Map(chars.map((c) => [c.name.trim().toLowerCase(), c.id]));
  const out = beat.characters
    .map((x) => (ids.has(x) ? x : byName.get(x.trim().toLowerCase())))
    .filter((x): x is string => !!x);
  return { ...beat, characters: [...new Set(out)] };
}

// ---------------------------------------------------------------------------
// Generate (job 'beats.generate')
// ---------------------------------------------------------------------------

export interface BeatJobData {
  workspaceId: string;
  seriesId: string;
  userId: string;
  episodeCount?: number;
}

export async function runBeatChain(data: BeatJobData, deps: BeatDeps) {
  const database = deps.database ?? defaultDb();
  const c = await seriesCtx(data.workspaceId, data.seriesId, database);
  const n = data.episodeCount ?? c.s.format.episode_count;
  if (c.s.format.paywall_episode > n + 1) throw new AppError("BAD_REQUEST", "The series must have more episodes than the paywall episode");
  const vars = { ...commonVars(c), episode_count: n, midpoint_episode: Math.round(n / 2) };
  const llm = { workspaceId: data.workspaceId, userId: data.userId, language: c.s.language };
  const batches = Math.ceil(n / GEN_BATCH);
  const totalSteps = 1 + batches + Math.ceil(n / SCORE_BATCH);
  let step = 0;
  const tick = async () => deps.onProgress?.((++step / totalSteps) * 100);

  const allocation = await call(deps.gateway, "beats.allocate", vars, allocationSchema, llm, 8000);
  const alloc = normaliseAllocation(allocation, n, c.s.format.paywall_episode);
  await tick();

  const beats: Beat[] = [];
  let previous: string | null = null;
  for (let from = 1; from <= n; from += GEN_BATCH) {
    const to = Math.min(n, from + GEN_BATCH - 1);
    const recent = beats.slice(-3).map((b) => `ep ${b.number}: ${b.cliffhanger.type}`);
    const out: z.infer<typeof generatedBatchSchema> = await call(
      deps.gateway,
      "beats.generate",
      {
        ...vars,
        from,
        to,
        allocation_json: JSON.stringify(alloc.episodes.filter((e) => e.number >= from && e.number <= to)),
        previous_summary: previous,
        recent_cliffhanger_types: recent.length ? recent.join(", ") : "none yet",
      },
      generatedBatchSchema,
      llm,
      12000,
    );
    const got = new Map(out.beats.map((b) => [b.number, b]));
    for (let num = from; num <= to; num++) {
      const b = got.get(num);
      if (!b) throw new AppError("LLM_SCHEMA_INVALID", `The model skipped episode ${num}`);
      beats.push(normaliseCharacters(b, c.chars));
    }
    previous = out.batch_summary;
    await tick();
  }

  await saveGeneratedBeats(database, c.s.id, beats);
  const scored = await scoreAll({ ...data }, { ...deps, database }, async () => tick());
  await audit(
    { workspaceId: data.workspaceId, actorId: data.userId, action: "beats.generated", target: { type: "series", id: c.s.id }, payload: { episodes: n } },
    database,
  );
  return { episodes: n, scored };
}

/** Force the fixed anchors the planner relies on, whatever the model returned. */
export function normaliseAllocation(a: Allocation, n: number, paywall: number): Allocation {
  const byNum = new Map(a.episodes.map((e) => [e.number, e]));
  const eps = Array.from({ length: n }, (_, i) => {
    const num = i + 1;
    const e = byNum.get(num) ?? { number: num, act: Math.min(4, 1 + Math.floor((i / n) * 4)), arc_role: "escalation" as const, focus: "Continue the main conflict" };
    let role = e.arc_role;
    if (num <= 3) role = "setup";
    else if (num <= 7) role = "dropoff_guard";
    if (paywall <= n && num === paywall - 1) role = "paywall_halfreveal";
    if (num === n) role = "finale";
    return { ...e, number: num, arc_role: role };
  });
  return { episodes: eps };
}

async function saveGeneratedBeats(database: DB, seriesId: string, beats: Beat[]) {
  await database.transaction(async (tx) => {
    const existing = await tx.select().from(episodes).where(eq(episodes.series_id, seriesId));
    const byNum = new Map(existing.map((e) => [e.number, e]));
    for (const b of beats) {
      const cur = byNum.get(b.number);
      if (cur) {
        await tx.update(episodes).set({ beat: b, title: b.title, scores: {} }).where(eq(episodes.id, cur.id));
      } else {
        await tx.insert(episodes).values({ series_id: seriesId, number: b.number, title: b.title, beat: b, status: "planned" });
      }
    }
    // Episodes beyond the new count are removed only if nobody has written a script for them.
    const extra = existing.filter((e) => e.number > beats.length);
    if (extra.length) {
      const withScripts = await tx
        .select({ id: scriptVersions.episode_id })
        .from(scriptVersions)
        .where(inArray(scriptVersions.episode_id, extra.map((e) => e.id)));
      const keep = new Set(withScripts.map((w) => w.id));
      const drop = extra.filter((e) => !keep.has(e.id)).map((e) => e.id);
      if (drop.length) await tx.delete(episodes).where(inArray(episodes.id, drop));
    }
    await tx.update(series).set({ status: sql`case when ${series.status} = 'draft' then 'writing'::series_status else ${series.status} end` }).where(eq(series.id, seriesId));
  });
}

// ---------------------------------------------------------------------------
// Score (job 'beats.score')
// ---------------------------------------------------------------------------

export async function runBeatScore(data: Omit<BeatJobData, "episodeCount">, deps: BeatDeps) {
  const database = deps.database ?? defaultDb();
  const total = await database.select({ id: episodes.id }).from(episodes).where(eq(episodes.series_id, data.seriesId));
  let done = 0;
  const batches = Math.max(1, Math.ceil(total.length / SCORE_BATCH));
  const n = await scoreAll(data, { ...deps, database }, async () => deps.onProgress?.((++done / batches) * 100));
  await audit(
    { workspaceId: data.workspaceId, actorId: data.userId, action: "beats.scored", target: { type: "series", id: data.seriesId }, payload: { episodes: n } },
    database,
  );
  return { scored: n };
}

async function scoreAll(data: Omit<BeatJobData, "episodeCount">, deps: BeatDeps & { database: DB }, tick: () => Promise<void>) {
  const c = await seriesCtx(data.workspaceId, data.seriesId, deps.database);
  const rows = await listEpisodes(c.s.id, deps.database);
  const withBeats = rows.filter((r) => beatSchema.safeParse(r.beat).success);
  const llm = { workspaceId: data.workspaceId, userId: data.userId, language: c.s.language };
  for (let i = 0; i < withBeats.length; i += SCORE_BATCH) {
    const batch = withBeats.slice(i, i + SCORE_BATCH);
    const scores = await call(
      deps.gateway,
      "beats.score",
      { paywall_ep: c.s.format.paywall_episode, bible_summary: c.summary, beats_json: JSON.stringify(batch.map((b) => b.beat)) },
      beatScoresSchema,
      llm,
      6000,
    );
    const byNum = new Map(scores.map((x) => [x.number, x]));
    const now = new Date().toISOString();
    for (const ep of batch) {
      const sc = byNum.get(ep.number);
      if (sc) await deps.database.update(episodes).set({ scores: { ...sc, scored_at: now } satisfies StoredScore }).where(eq(episodes.id, ep.id));
    }
    await tick();
  }
  return withBeats.length;
}

// ---------------------------------------------------------------------------
// Read model for the planner page
// ---------------------------------------------------------------------------

export async function listEpisodes(seriesId: string, database: DB = defaultDb()): Promise<Episode[]> {
  return database.select().from(episodes).where(eq(episodes.series_id, seriesId)).orderBy(asc(episodes.number));
}

export interface PlannerEpisode {
  id: string;
  number: number;
  title: string | null;
  status: string;
  assignee_id: string | null;
  beat: Beat | null;
  score: StoredScore | null;
}

export async function beatPlanner(workspaceId: string, seriesId: string, database: DB = defaultDb()) {
  const s = await getSeries(workspaceId, seriesId, database);
  const sections = sectionsOf(await getBible(s.id, database));
  const rows = await listEpisodes(s.id, database);
  const chars = await database
    .select({ id: charactersTable.id, name: charactersTable.name_roman, name_native: charactersTable.name_native })
    .from(charactersTable)
    .where(eq(charactersTable.series_id, s.id))
    .orderBy(asc(charactersTable.sort));
  const eps: PlannerEpisode[] = rows.map((r) => {
    const b = beatSchema.safeParse(r.beat);
    const sc = r.scores as Partial<StoredScore>;
    return {
      id: r.id,
      number: r.number,
      title: r.title,
      status: r.status,
      assignee_id: r.assignee_id,
      beat: b.success ? { ...b.data, number: r.number } : null,
      score: typeof sc?.hook_score === "number" ? (sc as StoredScore) : null,
    };
  });
  return {
    series: s,
    episodes: eps,
    characters: chars,
    twistIds: (sections.twists ?? []).map((t) => t.id),
    rules: rulesFor(eps, s.format.paywall_episode, chars, (sections.twists ?? []).map((t) => t.id)),
  };
}

export function rulesFor(
  eps: PlannerEpisode[],
  paywall: number,
  chars: { id: string; name: string }[],
  twistIds: string[],
): RuleIssue[] {
  const beats = eps.filter((e) => e.beat).map((e) => e.beat!);
  const scores = new Map(eps.filter((e) => e.score && !e.score.stale).map((e) => [e.number, e.score as BeatScore]));
  return runBeatRules({ beats, scores, paywallEpisode: paywall, characters: chars, twistIds });
}

// ---------------------------------------------------------------------------
// Edits: fix (propose only), patch, reorder, add/remove, assign, paywall
// ---------------------------------------------------------------------------

async function episodeInWorkspace(workspaceId: string, episodeId: string, database: DB) {
  if (!/^[0-9a-f-]{36}$/i.test(episodeId)) throw new AppError("NOT_FOUND", "Episode not found");
  const [row] = await database
    .select({ episode: episodes, workspace_id: series.workspace_id })
    .from(episodes)
    .innerJoin(series, eq(series.id, episodes.series_id))
    .where(and(eq(episodes.id, episodeId), eq(series.workspace_id, workspaceId)))
    .limit(1);
  if (!row) throw new AppError("NOT_FOUND", "Episode not found");
  return row.episode;
}
export { episodeInWorkspace };

/** Ask the model for an improved beat. Nothing is saved: the user must accept the diff. */
export async function proposeBeatFix(
  ctx: { workspaceId: string; userId: string },
  episodeId: string,
  raw: unknown,
  deps: { gateway: GW; database?: DB },
): Promise<Beat> {
  const database = deps.database ?? defaultDb();
  const parsed = fixBeatInput.parse(raw ?? {});
  const instruction = parsed.instruction === "STRENGTHEN_HALF_REVEAL" ? STRENGTHEN_HALF_REVEAL : parsed.instruction;
  const ep = await episodeInWorkspace(ctx.workspaceId, episodeId, database);
  const beat = beatSchema.safeParse(ep.beat);
  if (!beat.success) throw new AppError("CONFLICT", "This episode has no beat yet");
  const c = await seriesCtx(ctx.workspaceId, ep.series_id, database);
  const neighbours = await database
    .select()
    .from(episodes)
    .where(and(eq(episodes.series_id, ep.series_id), inArray(episodes.number, [ep.number - 1, ep.number + 1])));
  const prev = neighbours.find((n) => n.number === ep.number - 1);
  const next = neighbours.find((n) => n.number === ep.number + 1);
  const proposed = await call(
    deps.gateway,
    "beats.fix",
    {
      ...commonVars(c),
      previous_json: prev ? JSON.stringify(prev.beat) : "none (this is the first episode)",
      next_json: next ? JSON.stringify(next.beat) : "none (this is the last episode)",
      beat_json: JSON.stringify(beat.data),
      score_json: JSON.stringify(ep.scores ?? {}),
      instruction: instruction ?? null,
    },
    beatSchema,
    { workspaceId: ctx.workspaceId, userId: ctx.userId, language: c.s.language },
    3000,
  );
  return { ...normaliseCharacters(proposed, c.chars), number: ep.number };
}

export const STRENGTHEN_HALF_REVEAL =
  "This is the episode right before the paywall. Make the cliffhanger the strongest half-reveal of the series: reveal part of the central secret on screen and withhold the rest, so the viewer must unlock the next episode.";

export async function patchBeat(actor: Actor, workspaceId: string, episodeId: string, raw: unknown, database: DB = defaultDb()) {
  const input = patchBeatInput.parse(raw);
  const ep = await episodeInWorkspace(workspaceId, episodeId, database);
  const beat: Beat = { ...input.beat, number: ep.number };
  const scores = ep.scores as Partial<StoredScore>;
  return database.transaction(async (tx) => {
    const [row] = await tx
      .update(episodes)
      .set({
        beat,
        title: input.title ?? beat.title,
        scores: typeof scores?.hook_score === "number" ? { ...scores, stale: true } : {},
      })
      .where(eq(episodes.id, ep.id))
      .returning();
    await audit({ workspaceId, actorId: actor.userId, action: "beat.updated", target: { type: "episode", id: ep.id }, payload: { number: ep.number, from_fix: !!input.from_fix } }, tx);
    if (input.from_fix) track("beat_fix_accepted", { userId: actor.userId, workspaceId, props: { number: ep.number } });
    return row;
  });
}

/** Renumber a series' episodes to match `order` (every episode id exactly once). */
export async function reorderEpisodes(actor: Actor, workspaceId: string, seriesId: string, raw: unknown, database: DB = defaultDb()) {
  const { order } = reorderInput.parse(raw);
  await getSeries(workspaceId, seriesId, database);
  return database.transaction(async (tx) => {
    const rows = await tx.select().from(episodes).where(eq(episodes.series_id, seriesId)).for("update");
    const ids = new Set(rows.map((r) => r.id));
    if (order.length !== rows.length || new Set(order).size !== order.length || !order.every((id) => ids.has(id))) {
      throw new AppError("BAD_REQUEST", "Order must list every episode exactly once");
    }
    await renumber(tx as unknown as DB, seriesId, order);
    await audit({ workspaceId, actorId: actor.userId, action: "beats.reordered", target: { type: "series", id: seriesId }, payload: { count: order.length } }, tx);
    return order.length;
  });
}

/** Two-phase renumbering so the (series_id, number) unique index never collides. */
async function renumber(tx: DB, seriesId: string, order: string[]) {
  await tx.update(episodes).set({ number: sql`-abs(${episodes.number}) - 1` }).where(eq(episodes.series_id, seriesId));
  for (const [i, id] of order.entries()) {
    const number = i + 1;
    await tx
      .update(episodes)
      .set({ number, beat: sql`case when ${episodes.beat} ? 'number' then jsonb_set(${episodes.beat}, '{number}', to_jsonb(${number}::int)) else ${episodes.beat} end` })
      .where(eq(episodes.id, id));
  }
}

export async function addEpisode(actor: Actor, workspaceId: string, seriesId: string, after: number | null, database: DB = defaultDb()) {
  await getSeries(workspaceId, seriesId, database);
  return database.transaction(async (tx) => {
    const rows = await tx.select().from(episodes).where(eq(episodes.series_id, seriesId)).orderBy(asc(episodes.number)).for("update");
    const pos = after === null ? rows.length : Math.max(0, Math.min(rows.length, after));
    const [created] = await tx.insert(episodes).values({ series_id: seriesId, number: 10_000, status: "planned" }).returning();
    const order = [...rows.slice(0, pos).map((r) => r.id), created.id, ...rows.slice(pos).map((r) => r.id)];
    await renumber(tx as unknown as DB, seriesId, order);
    await audit({ workspaceId, actorId: actor.userId, action: "episode.added", target: { type: "episode", id: created.id }, payload: { number: pos + 1 } }, tx);
    return { id: created.id, number: pos + 1 };
  });
}

export async function removeEpisode(actor: Actor, workspaceId: string, episodeId: string, database: DB = defaultDb()) {
  const ep = await episodeInWorkspace(workspaceId, episodeId, database);
  return database.transaction(async (tx) => {
    const [v] = await tx.select({ id: scriptVersions.id }).from(scriptVersions).where(eq(scriptVersions.episode_id, ep.id)).limit(1);
    if (v) throw new AppError("CONFLICT", "This episode already has a script. Archive it instead of deleting.");
    await tx.delete(episodes).where(eq(episodes.id, ep.id));
    const rest = await tx.select({ id: episodes.id }).from(episodes).where(eq(episodes.series_id, ep.series_id)).orderBy(asc(episodes.number));
    await renumber(tx as unknown as DB, ep.series_id, rest.map((r) => r.id));
    await audit({ workspaceId, actorId: actor.userId, action: "episode.removed", target: { type: "episode", id: ep.id }, payload: { number: ep.number } }, tx);
  });
}

export async function assignEpisodes(actor: Actor, workspaceId: string, seriesId: string, raw: unknown, database: DB = defaultDb()) {
  const input = assignInput.parse(raw);
  await getSeries(workspaceId, seriesId, database);
  if (input.assignee_id) {
    const [m] = await database
      .select()
      .from(members)
      .where(and(eq(members.workspace_id, workspaceId), eq(members.user_id, input.assignee_id)))
      .limit(1);
    if (!m) throw new AppError("BAD_REQUEST", "The assignee is not a member of this workspace");
  }
  const updated = await database
    .update(episodes)
    .set({ assignee_id: input.assignee_id })
    .where(and(eq(episodes.series_id, seriesId), inArray(episodes.id, input.episode_ids)))
    .returning({ id: episodes.id });
  await audit(
    { workspaceId, actorId: actor.userId, action: "episodes.assigned", target: { type: "series", id: seriesId }, payload: { episodes: updated.length, assignee_id: input.assignee_id } },
    database,
  );
  return updated.length;
}

export async function setPaywall(actor: Actor, workspaceId: string, seriesId: string, raw: unknown, database: DB = defaultDb()) {
  const { paywall_episode } = paywallInput.parse(raw);
  await getSeries(workspaceId, seriesId, database);
  await database.update(series).set({ paywall_override: paywall_episode }).where(eq(series.id, seriesId));
  await audit({ workspaceId, actorId: actor.userId, action: "series.paywall_set", target: { type: "series", id: seriesId }, payload: { paywall_episode } }, database);
  return paywall_episode;
}
