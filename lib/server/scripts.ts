import "server-only";
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { z } from "zod";
import { characters as charactersTable, episodes, glossaryTerms, scriptVersions, styleSamples, workspaces } from "@/db/schema";
import type { Episode } from "@/db/types";
import { can, type Role } from "@/lib/authz";
import { charsPerSecond, REGISTER_PASS_LANGUAGES, SCRIPT_NAMES, scriptForSeries } from "@/lib/languages";
import { beatSchema, type Beat } from "@/lib/schemas/beats";
import {
  continuityOutputSchema,
  draftOutputSchema,
  summaryOutputSchema,
  type Block,
  type ContinuityIssue,
  type ScriptContent,
} from "@/lib/schemas/script";
import { mergeRegisterPass, normaliseBlocks, plainText, wrongScriptShare } from "@/lib/script/checks";
import { estimate, lengthVerdict, type LengthVerdict } from "@/lib/script/length";
import { describeContentRules, describeRegister, LANGUAGE_LABELS, type Register } from "@/lib/series-options";
import { graphemeCount } from "@/lib/text";
import { audit } from "./audit";
import { episodeInWorkspace } from "./beats";
import { bibleSummary, getBible, sectionsOf } from "./bible";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";
import type { Gateway } from "./llm/gateway";
import { prompts as defaultPrompts } from "./llm/promptRegistry";
import type { FeatureKey } from "./llm/types";
import { getSeries, type SeriesWithFormat } from "./series";
import { retrieveStyleExamples } from "./style";

type GW = Pick<Gateway, "generateStructured" | "embed">;

export interface ScriptDeps {
  gateway: GW;
  database?: DB;
  onProgress?: (pct: number) => Promise<void> | void;
}

export interface DraftJobData {
  workspaceId: string;
  seriesId: string;
  userId: string;
  episodeId: string;
}

export interface BatchJobData {
  workspaceId: string;
  seriesId: string;
  userId: string;
  episodeIds: string[];
}

const WRONG_SCRIPT_LIMIT = 0.2;
const MAX_LENGTH_FIXES = 2;

/** Writers may generate only for episodes assigned to them; head writers and above for any. */
export function canGenerateFor(member: { role: Role; user_id: string }, episode: Pick<Episode, "assignee_id">): boolean {
  if (can(member, "edit_bible")) return true;
  return can(member, "write_scripts") && episode.assignee_id === member.user_id;
}

export function scriptVars(s: SeriesWithFormat, glossary: string) {
  const reg = s.register as Register;
  const script = scriptForSeries(s.language, s.script_system);
  return {
    episode_count: s.format.episode_count,
    seconds_min: s.format.episode_seconds_min,
    seconds_max: s.format.episode_seconds_max,
    language_label: LANGUAGE_LABELS[s.language] ?? s.language,
    script_name: SCRIPT_NAMES[script] ?? script,
    hinglish: s.language === "hinglish",
    code_mix_pct: reg.code_mix_pct ?? 30,
    setting: reg.setting ?? "metro",
    generation: { genz: "Gen Z", millennial: "millennial", older: "older" }[reg.generation ?? "millennial"],
    register_description: describeRegister(s.language, reg, s.script_system),
    dialect: reg.dialect && reg.dialect !== "none" ? reg.dialect : null,
    action_language: s.language === "hi" || s.language === "mr" ? `${LANGUAGE_LABELS[s.language]} (Devanagari)` : "English",
    content_rules: describeContentRules(s.content_rules),
    glossary,
  };
}

export async function call<T>(
  gw: GW,
  feature: FeatureKey,
  vars: Record<string, unknown>,
  schema: z.ZodType<T>,
  ctx: { workspaceId: string; userId: string; language: string },
  maxTokens = 6000,
): Promise<T> {
  const p = defaultPrompts().render(feature, vars);
  const { data } = await gw.generateStructured(
    {
      feature,
      system: p.system,
      messages: [{ role: "user", content: p.user }],
      maxTokens,
      temperature: feature === "script.draft" ? 0.9 : 0.4,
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

/** "Story so far": summaries of the three previous episodes (beat as fallback). */
async function rollingSummary(database: DB, seriesId: string, number: number, take = 3): Promise<string> {
  const prev = await database
    .select()
    .from(episodes)
    .where(and(eq(episodes.series_id, seriesId), lt(episodes.number, number)))
    .orderBy(desc(episodes.number))
    .limit(take);
  if (prev.length === 0) return "This is the first episode.";
  return prev
    .reverse()
    .map((e) => {
      if (e.summary) return `Ep ${e.number}: ${e.summary}`;
      const b = beatSchema.safeParse(e.beat);
      return b.success ? `Ep ${e.number} (planned): ${b.data.escalation} Ends: ${b.data.cliffhanger.text}` : `Ep ${e.number}: (no summary)`;
    })
    .join("\n");
}

async function allPreviousSummaries(database: DB, seriesId: string, number: number): Promise<string> {
  const prev = await database
    .select({ number: episodes.number, summary: episodes.summary })
    .from(episodes)
    .where(and(eq(episodes.series_id, seriesId), lt(episodes.number, number)))
    .orderBy(asc(episodes.number));
  const lines = prev.filter((p) => p.summary).map((p) => `Ep ${p.number}: ${p.summary}`);
  return lines.length ? lines.join("\n") : "None yet.";
}

export interface DraftResult {
  episode_id: string;
  version_id: string;
  version_no: number;
  est_total_ms: number;
  length: LengthVerdict;
  continuity_issues: number;
  warnings: string[];
}

/** The full draft pipeline for one episode (job 'script.draft'). */
export async function draftEpisode(data: DraftJobData, deps: ScriptDeps): Promise<DraftResult> {
  const database = deps.database ?? defaultDb();
  const report = (p: number) => deps.onProgress?.(p);
  const s = await getSeries(data.workspaceId, data.seriesId, database);
  const ep = await episodeInWorkspace(data.workspaceId, data.episodeId, database);
  if (ep.series_id !== s.id) throw new AppError("NOT_FOUND", "Episode not found");
  const beatParse = beatSchema.safeParse(ep.beat);
  if (!beatParse.success) throw new AppError("CONFLICT", `Episode ${ep.number} has no beat yet. Plan beats first.`);
  const beat: Beat = { ...beatParse.data, number: ep.number };
  const llm = { workspaceId: data.workspaceId, userId: data.userId, language: s.language };
  const warnings: string[] = [];

  // a) context
  const [ws] = await database.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, data.workspaceId));
  const cps = charsPerSecond(s.language, ws?.settings?.speech_rates);
  const allChars = await database.select().from(charactersTable).where(eq(charactersTable.series_id, s.id)).orderBy(asc(charactersTable.sort));
  const present = allChars.filter((c) => beat.characters.includes(c.id));
  const cast = present.length ? present : allChars.slice(0, 3);
  const bible = sectionsOf(await getBible(s.id, database));
  const catchphrases = new Map((bible.characters ?? []).map((c) => [c.name_roman.toLowerCase(), c.catchphrase]));
  const glossaryRows = await database.select().from(glossaryTerms).where(eq(glossaryTerms.series_id, s.id));
  const glossary = glossaryRows.length
    ? glossaryRows.map((g) => `${g.term_native}${g.term_roman ? ` (${g.term_roman})` : ""}`).join("; ")
    : "none";
  const vars = scriptVars(s, glossary);
  const style = await styleExamplesFor(s, beat, data, deps.gateway, database);
  await report(10);

  // b) draft (+ c) wrong-script retry)
  const expected = scriptForSeries(s.language, s.script_system);
  const allowLatin = expected !== "Latn";
  const draftVars = {
    ...vars,
    number: ep.number,
    characters_json: JSON.stringify(
      cast.map((c) => ({
        character_id: c.id,
        name: c.name_roman,
        name_native: c.name_native,
        archetype: c.archetype,
        speech_style: c.speech_style,
        catchphrase: catchphrases.get(c.name_roman.toLowerCase()) ?? null,
      })),
    ),
    style_examples: style,
    rolling_summary: await rollingSummary(database, s.id, ep.number),
    beat_json: JSON.stringify(beat),
    extra_instruction: null as string | null,
  };
  let out = await call(deps.gateway, "script.draft", draftVars, draftOutputSchema, llm, 8000);
  let share = wrongScriptShare(out.blocks, expected, allowLatin);
  if (share > WRONG_SCRIPT_LIMIT) {
    out = await call(
      deps.gateway,
      "script.draft",
      {
        ...draftVars,
        extra_instruction: `Your previous draft used the wrong script for ${Math.round(share * 100)}% of the dialogue. Every dialogue line MUST be written in ${vars.script_name} script${allowLatin ? " (English words may stay in Roman letters)" : ""}.`,
      },
      draftOutputSchema,
      llm,
      8000,
    );
    share = wrongScriptShare(out.blocks, expected, allowLatin);
    if (share > WRONG_SCRIPT_LIMIT) warnings.push(`${Math.round(share * 100)}% of dialogue is not in ${vars.script_name} script`);
  }
  const first = normaliseBlocks(out.blocks, allChars);
  let blocks = first.blocks;
  const autoMarkers = first.autoMarkers;
  if (autoMarkers.length) warnings.push(`Added missing ${autoMarkers.join(" and ")}`);
  await report(40);

  // d) length guard
  const minMs = s.format.episode_seconds_min * 1000;
  const maxMs = s.format.episode_seconds_max * 1000;
  let est = estimate(blocks, cps);
  let verdict = lengthVerdict(est.total, minMs, maxMs);
  for (let i = 0; i < MAX_LENGTH_FIXES && verdict !== "ok"; i++) {
    const target = Math.round((minMs + maxMs) / 2000);
    const instruction =
      verdict === "too_long"
        ? `Tighten this episode to about ${target} seconds of screen time (now about ${Math.round(est.total / 1000)} s). Cut filler lines and action, keep the hook and the cliffhanger.`
        : `Expand this episode to about ${target} seconds of screen time (now about ${Math.round(est.total / 1000)} s). Add escalation in the middle, keep the hook and the cliffhanger.`;
    const rewritten = await call(deps.gateway, "script.rewrite_selection", { ...vars, instruction, blocks_json: JSON.stringify(blocks) }, draftOutputSchema, llm, 8000);
    ({ blocks } = normaliseBlocks(rewritten.blocks, allChars));
    est = estimate(blocks, cps);
    verdict = lengthVerdict(est.total, minMs, maxMs);
  }
  if (verdict !== "ok") warnings.push(`Estimated length ${Math.round(est.total / 1000)} s is outside ${s.format.episode_seconds_min}–${s.format.episode_seconds_max} s`);
  blocks = est.blocks;
  await report(60);

  // e) register pass
  let registerPass: "applied" | "rejected" | "skipped" = "skipped";
  const reg = s.register as Register;
  if (REGISTER_PASS_LANGUAGES.includes(s.language) || (reg.dialect && reg.dialect !== "none")) {
    const pass = await call(deps.gateway, "script.register_pass", { ...vars, blocks_json: JSON.stringify(blocks) }, draftOutputSchema, llm, 8000);
    const merged = mergeRegisterPass(blocks, pass.blocks, (t) => graphemeCount(t));
    if (merged) {
      registerPass = "applied";
      est = estimate(merged, cps);
      blocks = est.blocks;
    } else {
      registerPass = "rejected";
      warnings.push("Register pass changed dialogue length by more than 10%; kept the original lines");
    }
  }
  await report(70);

  // f) continuity (report only)
  const continuity = await call(
    deps.gateway,
    "script.continuity",
    {
      bible_summary: bibleSummary(bible),
      previous_summaries: await allPreviousSummaries(database, s.id, ep.number),
      number: ep.number,
      blocks_json: JSON.stringify(blocks),
    },
    continuityOutputSchema,
    llm,
    3000,
  );
  await report(85);

  // rolling summary for later episodes (cheap model)
  const text = plainText(blocks);
  const { summary } = await call(deps.gateway, "script.summary", { number: ep.number, script_text: text }, summaryOutputSchema, llm, 600);

  // g) save
  const content: ScriptContent = { blocks, language: s.language, script: expected, est_total_ms: est.total };
  const saved = await saveVersion(database, {
    episodeId: ep.id,
    content,
    authorId: data.userId,
    source: "ai",
    aiSharePct: 100,
    metadata: {
      generator: { prompt: "script.draft/v1", register_pass: registerPass },
      length: { est_total_ms: est.total, target_ms: [minMs, maxMs], verdict, chars_per_second: cps },
      continuity: continuity.issues satisfies ContinuityIssue[],
      warnings,
    },
  });
  await database.update(episodes).set({ status: "draft", summary: summary.slice(0, 1200) }).where(eq(episodes.id, ep.id));
  await audit(
    {
      workspaceId: data.workspaceId,
      actorId: data.userId,
      action: "script.drafted",
      target: { type: "episode", id: ep.id },
      payload: { version_no: saved.version_no, est_total_ms: est.total, continuity_issues: continuity.issues.length },
    },
    database,
  );
  await report(100);
  return {
    episode_id: ep.id,
    version_id: saved.id,
    version_no: saved.version_no,
    est_total_ms: est.total,
    length: verdict,
    continuity_issues: continuity.issues.length,
    warnings,
  };
}

async function styleExamplesFor(s: SeriesWithFormat, beat: Beat, data: DraftJobData, gw: GW, database: DB): Promise<string> {
  const [{ n }] = await database
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(styleSamples)
    .where(and(eq(styleSamples.workspace_id, data.workspaceId), eq(styleSamples.language, s.language)));
  if (!n) return "none";
  const ex = await retrieveStyleExamples(
    {
      workspaceId: data.workspaceId,
      userId: data.userId,
      language: s.language,
      genre: s.genre,
      sceneTypes: ["hook", "cliffhanger", "confrontation", "reveal"],
      queryText: `${beat.hook.text}\n${beat.escalation}\n${beat.cliffhanger.text}`,
      k: 3,
    },
    { gateway: gw, database },
  );
  return ex.length ? ex.map((e, i) => `--- Example ${i + 1} (${e.scene_type ?? "scene"}) ---\n${e.text}`).join("\n") : "none";
}

export async function saveVersion(
  database: DB,
  v: { episodeId: string; content: ScriptContent; authorId: string | null; source: "ai" | "human" | "mixed"; aiSharePct: number; metadata: Record<string, unknown>; label?: string },
) {
  return database.transaction(async (tx) => {
    await tx.select({ id: episodes.id }).from(episodes).where(eq(episodes.id, v.episodeId)).for("update");
    const [{ max }] = await tx
      .select({ max: sql<number>`coalesce(max(${scriptVersions.version_no}), 0)`.mapWith(Number) })
      .from(scriptVersions)
      .where(eq(scriptVersions.episode_id, v.episodeId));
    const [row] = await tx
      .insert(scriptVersions)
      .values({
        episode_id: v.episodeId,
        version_no: max + 1,
        content: v.content,
        plain_text: plainText(v.content.blocks as Block[]),
        language: v.content.language,
        author_id: v.authorId,
        source: v.source,
        ai_share_pct: v.aiSharePct,
        label: v.label ?? null,
        metadata: v.metadata,
      })
      .returning();
    await tx.update(episodes).set({ current_version_id: row.id }).where(eq(episodes.id, v.episodeId));
    return row;
  });
}

/** Job 'script.batch': draft episodes one at a time, in episode order, so summaries chain. */
export async function draftBatch(data: BatchJobData, deps: ScriptDeps) {
  const database = deps.database ?? defaultDb();
  const rows = await database
    .select({ id: episodes.id, number: episodes.number })
    .from(episodes)
    .where(and(eq(episodes.series_id, data.seriesId), inArray(episodes.id, data.episodeIds)))
    .orderBy(asc(episodes.number));
  const results: (DraftResult | { episode_id: string; number: number; error: string })[] = [];
  for (const [i, r] of rows.entries()) {
    try {
      const res = await draftEpisode(
        { ...data, episodeId: r.id },
        { ...deps, database, onProgress: (p) => deps.onProgress?.(((i + p / 100) / rows.length) * 100) },
      );
      results.push(res);
    } catch (err) {
      await database.update(episodes).set({ status: sql`case when ${episodes.current_version_id} is null then 'planned'::episode_status else ${episodes.status} end` }).where(eq(episodes.id, r.id));
      results.push({ episode_id: r.id, number: r.number, error: err instanceof AppError ? err.message : "Draft failed" });
      if (err instanceof AppError && err.code === "LLM_BUDGET_EXCEEDED") break;
    }
  }
  return { results };
}

/** Mark episodes as drafting before enqueueing (the table shows progress). */
export async function markDrafting(database: DB, episodeIds: string[]) {
  await database
    .update(episodes)
    .set({ status: "drafting" })
    .where(and(inArray(episodes.id, episodeIds), sql`${episodes.status} in ('planned', 'draft', 'drafting')`));
}

/** Episodes table read model. */
export async function episodesTable(workspaceId: string, seriesId: string, database: DB = defaultDb()) {
  const s = await getSeries(workspaceId, seriesId, database);
  const rows = await database
    .select({
      id: episodes.id,
      number: episodes.number,
      title: episodes.title,
      status: episodes.status,
      assignee_id: episodes.assignee_id,
      scores: episodes.scores,
      has_beat: sql<boolean>`${episodes.beat} ? 'hook'`,
      version_no: scriptVersions.version_no,
      est_total_ms: sql<number | null>`(${scriptVersions.content}->>'est_total_ms')::int`,
      continuity: sql<number | null>`jsonb_array_length(coalesce(${scriptVersions.metadata}->'continuity', '[]'::jsonb))`,
    })
    .from(episodes)
    .leftJoin(scriptVersions, eq(scriptVersions.id, episodes.current_version_id))
    .where(eq(episodes.series_id, s.id))
    .orderBy(asc(episodes.number));
  return { series: s, rows };
}
