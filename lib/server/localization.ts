import "server-only";
import { assertFeature, assertLanguage } from "./billing/entitlements";
import { createHash, randomUUID } from "node:crypto";
import JSZip from "jszip";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { characters as charactersTable, episodes, glossaryTerms, llmCalls, localizations, mediaAssets, scriptVersions, series as seriesTable, translatedLines, workspaces } from "@/db/schema";
import { can } from "@/lib/authz";
import { languageConfig, LANGUAGES, readingSpeedCap, sarvamCode, subtitleLineLimit } from "@/lib/languages";
import { lineFlags } from "@/lib/loc/flags";
import { lockGlossary, restoreGlossary, type LockTerm } from "@/lib/loc/glossary";
import { buildCues, toAss, toSrt, validateSrt, type SrtOptions, type TimedLine } from "@/lib/loc/srt";
import { llmTranslationSchema, srtOptionsInput, startLocalizationInput, updateLineInput, type SrtExportOptions } from "@/lib/schemas/loc";
import type { Block, ScriptContent } from "@/lib/schemas/script";
import { ACTION_BLOCK_MS, ONSCREEN_BLOCK_MS } from "@/lib/script/length";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import { audit } from "./audit";
import { db as defaultDb, type DB } from "./db";
import type { Actor } from "./editor";
import { AppError } from "./errors";
import type { Gateway } from "./llm/gateway";
import { prompts as defaultPrompts } from "./llm/promptRegistry";
import { DEFAULT_MONTHLY_BUDGET_PAISE } from "./llm/gateway";
import type { SarvamTranslateInput } from "./llm/providers/sarvam";
import { dbUsageStore } from "./llm/store";
import { getSeries } from "./series";
import { assetKey, storage as defaultStorage, type ObjectStorage } from "./storage";

/** Sarvam machine translation (and transliteration) behind an interface for tests. */
export interface MachineTranslator {
  translate(input: SarvamTranslateInput): Promise<string>;
  transliterate(input: { text: string; source: string; target: string }): Promise<string>;
}

/** Sarvam Translate is billed ₹2 per 1,000 characters (as of 2026-12, see README). */
export const SARVAM_TRANSLATE_PAISE_PER_1K = 200;
export const SARVAM_TRANSLATE_MODEL = "mayura:v1";

type GW = Pick<Gateway, "generateStructured">;
export interface LocDeps {
  gateway: GW;
  translator?: MachineTranslator | null;
  database?: DB;
  storage?: ObjectStorage;
  onProgress?: (pct: number) => Promise<void> | void;
}

const TEXT_TYPES = ["dialogue", "onscreen_text"] as const;

async function locInWorkspace(database: DB, workspaceId: string, locId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(locId)) throw new AppError("NOT_FOUND", "Localization not found");
  const [row] = await database
    .select({ loc: localizations, workspace_id: seriesTable.workspace_id })
    .from(localizations)
    .innerJoin(seriesTable, eq(seriesTable.id, localizations.series_id))
    .where(and(eq(localizations.id, locId), eq(seriesTable.workspace_id, workspaceId)));
  if (!row) throw new AppError("NOT_FOUND", "Localization not found");
  return row.loc;
}

async function currentContent(database: DB, episodeId: string): Promise<ScriptContent | null> {
  const [row] = await database
    .select({ content: scriptVersions.content })
    .from(episodes)
    .innerJoin(scriptVersions, eq(scriptVersions.id, episodes.current_version_id))
    .where(eq(episodes.id, episodeId));
  return (row?.content as ScriptContent | undefined) ?? null;
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

/** Create (or extend) a localization with a line for every dialogue / on-screen block of approved episodes. */
export async function startLocalization(actor: Actor, seriesId: string, raw: unknown, database: DB = defaultDb()) {
  if (!can({ role: actor.role }, "localize")) throw new AppError("FORBIDDEN", "You can't start a localization");
  const { target_language } = startLocalizationInput.parse(raw);
  await assertFeature(actor.workspaceId, "localization", database);
  await assertLanguage(actor.workspaceId, target_language, database);
  const s = await getSeries(actor.workspaceId, seriesId, database);
  if (target_language === s.language || (s.language === "hinglish" && target_language === "hi")) throw new AppError("BAD_REQUEST", "Pick a language different from the series language");
  const approved = await database
    .select({ id: episodes.id, number: episodes.number })
    .from(episodes)
    .where(and(eq(episodes.series_id, s.id), eq(episodes.status, "approved")))
    .orderBy(asc(episodes.number));
  if (!approved.length) throw new AppError("CONFLICT", "Approve some episodes before localizing");
  return database.transaction(async (tx) => {
    await tx.insert(localizations).values({ series_id: s.id, target_language }).onConflictDoNothing();
    const [loc] = await tx.select().from(localizations).where(and(eq(localizations.series_id, s.id), eq(localizations.target_language, target_language)));
    const existing = new Set(
      (await tx.selectDistinct({ episode_id: translatedLines.episode_id }).from(translatedLines).where(eq(translatedLines.localization_id, loc.id))).map((r) => r.episode_id),
    );
    const added: string[] = [];
    for (const ep of approved) {
      if (existing.has(ep.id)) continue;
      const content = await currentContent(tx as unknown as DB, ep.id);
      const rows = (content?.blocks ?? []).filter((b): b is Extract<Block, { type: "dialogue" | "onscreen_text" }> => (TEXT_TYPES as readonly string[]).includes(b.type));
      if (!rows.length) continue;
      await tx.insert(translatedLines).values(rows.map((b) => ({ localization_id: loc.id, episode_id: ep.id, block_id: b.id, source_text: b.text })));
      added.push(ep.id);
    }
    await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "localization.started", target: { type: "localization", id: loc.id }, payload: { target_language, episodes: added.length } }, tx);
    return { localization: loc, episode_ids: added };
  });
}

export async function listLocalizations(workspaceId: string, seriesId: string, database: DB = defaultDb()) {
  const s = await getSeries(workspaceId, seriesId, database);
  return database
    .select({
      id: localizations.id,
      target_language: localizations.target_language,
      status: localizations.status,
      total: sql<number>`(select count(*) from translated_lines t where t.localization_id = "localizations"."id")`.mapWith(Number),
      approved: sql<number>`(select count(*) from translated_lines t where t.localization_id = "localizations"."id" and t.status = 'approved')`.mapWith(Number),
      flagged: sql<number>`(select count(*) from translated_lines t where t.localization_id = "localizations"."id" and t.status = 'flagged')`.mapWith(Number),
    })
    .from(localizations)
    .where(eq(localizations.series_id, s.id))
    .orderBy(asc(localizations.created_at));
}

// ---------------------------------------------------------------------------
// Translation (job 'loc.translate', one episode)
// ---------------------------------------------------------------------------

export interface TranslateJob {
  workspaceId: string;
  userId: string;
  localizationId: string;
  episodeId: string;
}

interface Term extends LockTerm {
  key: string;
  translations: Record<string, string>;
  do_not_translate: boolean;
  kind: string;
}

export async function translateEpisode(job: TranslateJob, deps: LocDeps) {
  const database = deps.database ?? defaultDb();
  const loc = await locInWorkspace(database, job.workspaceId, job.localizationId);
  const s = await getSeries(job.workspaceId, loc.series_id, database);
  const target = loc.target_language;
  const tgtScript = languageConfig(target).script;
  const srcCode = sarvamCode(s.language);
  const tgtCode = sarvamCode(target);
  const [ws] = await database.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, job.workspaceId));
  const ratio = ws?.settings?.loc_length_ratio ?? 1.25;

  const lines = await database
    .select()
    .from(translatedLines)
    .where(and(eq(translatedLines.localization_id, loc.id), eq(translatedLines.episode_id, job.episodeId), inArray(translatedLines.status, ["draft", "flagged"])));
  if (!lines.length) return { translated: 0 };
  const content = await currentContent(database, job.episodeId);
  const blocks = content?.blocks ?? [];
  const blockById = new Map(blocks.map((b) => [b.id, b]));

  // Glossary + character names, locked as placeholders.
  const glossary = await database.select().from(glossaryTerms).where(eq(glossaryTerms.series_id, s.id));
  const chars = await database.select().from(charactersTable).where(eq(charactersTable.series_id, s.id));
  const terms: Term[] = [
    ...glossary.map((g) => ({ id: g.id, key: `g:${g.id}`, term_native: g.term_native, term_roman: g.term_roman, translations: g.translations ?? {}, do_not_translate: g.do_not_translate, kind: g.kind })),
    ...chars
      .filter((c) => !glossary.some((g) => g.term_native === c.name_native || g.term_roman === c.name_roman))
      .map((c) => ({ id: c.id, key: `c:${c.id}`, term_native: c.name_native, term_roman: c.name_roman, translations: {}, do_not_translate: true, kind: "name" })),
  ];
  const termById = new Map(terms.map((t) => [t.id, t]));
  const nameMap: Record<string, string> = { ...(loc.name_map ?? {}) };
  let nameMapChanged = false;
  async function transliterated(t: Term): Promise<string | null> {
    if (nameMap[t.key]) return nameMap[t.key];
    let out: string | null = null;
    if (tgtScript === "Latn") out = t.term_roman ?? null;
    else if (deps.translator) {
      // Sarvam transliterates Indic <-> English only, so go through the Roman form.
      const roman = t.term_roman ?? (await deps.translator.transliterate({ text: t.term_native, source: srcCode, target: "en-IN" }).catch(() => null));
      out = roman ? await deps.translator.transliterate({ text: roman, source: "en-IN", target: tgtCode }).catch(() => null) : null;
    }
    if (out) {
      nameMap[t.key] = out.trim();
      nameMapChanged = true;
    }
    return out?.trim() ?? null;
  }
  // Resolve every term once (async), then restore synchronously.
  const rendered = new Map<string, string | null>();
  for (const t of terms) {
    const tr = t.translations[target];
    rendered.set(t.id, tr ? tr : t.do_not_translate || t.kind === "name" ? await transliterated(t) : null);
  }
  await deps.onProgress?.(15);

  const locked = lines.map((l) => ({ line: l, ...lockGlossary(l.source_text, terms) }));
  const results = new Map<string, string>();
  const budget = dbUsageStore(database);
  let useMt = !!deps.translator;
  // The workspace can route loc.translate to an LLM first.
  const firstRoute = ws?.settings?.routing?.["loc.translate"]?.[0]?.provider;
  if (firstRoute && firstRoute !== "sarvam") useMt = false;

  if (useMt) {
    const settings = await budget.settings(job.workspaceId);
    const cap = settings.monthly_llm_budget_paise ?? DEFAULT_MONTHLY_BUDGET_PAISE;
    for (const [i, l] of locked.entries()) {
      if ((await budget.monthToDateCostPaise(job.workspaceId, new Date())) >= cap) throw new AppError("LLM_BUDGET_EXCEEDED", "This workspace has used its AI budget for the month.");
      const b = blockById.get(l.line.block_id);
      const char = b?.type === "dialogue" && b.character_id ? chars.find((c) => c.id === b.character_id) : undefined;
      const gender = char?.gender?.toLowerCase().startsWith("f") ? "Female" : char?.gender?.toLowerCase().startsWith("m") ? "Male" : undefined;
      const started = Date.now();
      const chars_n = l.text.length;
      try {
        const out = await deps.translator!.translate({ text: l.text, source: srcCode, target: tgtCode, speakerGender: gender, mode: "modern-colloquial" });
        results.set(l.line.id, out);
        await database.insert(llmCalls).values({
          workspace_id: job.workspaceId,
          user_id: job.userId,
          feature: "loc.translate",
          provider: "sarvam",
          model: SARVAM_TRANSLATE_MODEL,
          prompt_id: "sarvam.translate",
          input_tokens: chars_n,
          output_tokens: out.length,
          cost_paise: Math.ceil((chars_n * SARVAM_TRANSLATE_PAISE_PER_1K) / 1000),
          latency_ms: Date.now() - started,
          status: "ok",
        });
      } catch (err) {
        await database.insert(llmCalls).values({ workspace_id: job.workspaceId, user_id: job.userId, feature: "loc.translate", provider: "sarvam", model: SARVAM_TRANSLATE_MODEL, prompt_id: "sarvam.translate", status: "fallback", latency_ms: Date.now() - started, error: String(err).slice(0, 300) });
        useMt = false; // rest of the episode goes through the LLM route
        break;
      }
      await deps.onProgress?.(15 + (65 * (i + 1)) / locked.length);
    }
  }

  const pending = locked.filter((l) => !results.has(l.line.id));
  if (pending.length) {
    // LLM route: whole scenes for context.
    const sceneOf = new Map<string, number>();
    let scene = 0;
    for (const b of blocks) {
      if (b.type === "scene") scene++;
      sceneOf.set(b.id, scene);
    }
    const byScene = new Map<number, typeof pending>();
    for (const p of pending) {
      const k = sceneOf.get(p.line.block_id) ?? 0;
      byScene.set(k, [...(byScene.get(k) ?? []), p]);
    }
    const speech = JSON.stringify(chars.map((c) => ({ name: c.name_roman, speech_style: c.speech_style })));
    for (const group of byScene.values()) {
      const p = defaultPrompts().render("loc.translate", {
        src: LANGUAGE_LABELS[s.language] ?? s.language,
        tgt: LANGUAGE_LABELS[target] ?? target,
        tgt_script: tgtScript,
        setting: (s.register as { setting?: string })?.setting ?? "metro",
        speech_styles: speech,
        lines_json: JSON.stringify(
          group.map((g) => {
            const b = blockById.get(g.line.block_id);
            return { block_id: g.line.block_id, type: b?.type ?? "dialogue", character: b?.type === "dialogue" ? b.character : null, text: g.text };
          }),
        ),
      });
      const { data } = await deps.gateway.generateStructured(
        { feature: "loc.translate", system: p.system, messages: [{ role: "user", content: p.user }], maxTokens: 4000, jsonMode: true, language: target, workspaceId: job.workspaceId, userId: job.userId, promptId: p.id, promptVersion: p.version },
        llmTranslationSchema,
      );
      for (const out of data.lines) {
        const g = group.find((x) => x.line.block_id === out.block_id);
        if (g) results.set(g.line.id, out.text);
      }
    }
  }
  await deps.onProgress?.(85);

  let translated = 0;
  for (const l of locked) {
    const raw = results.get(l.line.id) ?? "";
    const restored = restoreGlossary(raw, l.map, (id) => rendered.get(id) ?? null, (id) => termById.get(id)?.term_roman ?? termById.get(id)?.term_native ?? "");
    const text = restored.text.normalize("NFC").trim();
    const flags = lineFlags({ source: l.line.source_text, target: text, targetScript: tgtScript, glossaryMissing: restored.missing, lengthRatio: ratio });
    await database
      .update(translatedLines)
      .set({ target_text: text || null, flags, status: flags.length ? "flagged" : "draft" })
      .where(eq(translatedLines.id, l.line.id));
    if (text) translated++;
  }
  if (nameMapChanged) await database.update(localizations).set({ name_map: nameMap }).where(eq(localizations.id, loc.id));
  const [{ left }] = await database
    .select({ left: sql<number>`count(*)`.mapWith(Number) })
    .from(translatedLines)
    .where(and(eq(translatedLines.localization_id, loc.id), isNull(translatedLines.target_text)));
  if (left === 0 && loc.status === "translating") await database.update(localizations).set({ status: "reviewing" }).where(eq(localizations.id, loc.id));
  await deps.onProgress?.(100);
  return { translated };
}

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

export async function reviewData(workspaceId: string, seriesId: string, language: string, database: DB = defaultDb()) {
  const s = await getSeries(workspaceId, seriesId, database);
  const [loc] = await database.select().from(localizations).where(and(eq(localizations.series_id, s.id), eq(localizations.target_language, language)));
  if (!loc) throw new AppError("NOT_FOUND", "Localization not found");
  const rows = await database
    .select({ line: translatedLines, number: episodes.number })
    .from(translatedLines)
    .innerJoin(episodes, eq(episodes.id, translatedLines.episode_id))
    .where(eq(translatedLines.localization_id, loc.id))
    .orderBy(asc(episodes.number), asc(translatedLines.created_at));
  const contents = new Map<string, Block[]>();
  for (const id of new Set(rows.map((r) => r.line.episode_id))) contents.set(id, (await currentContent(database, id))?.blocks ?? []);
  const lines = rows.map((r) => {
    const blocks = contents.get(r.line.episode_id) ?? [];
    const idx = blocks.findIndex((b) => b.id === r.line.block_id);
    const b = blocks[idx];
    return { ...r.line, episode_number: r.number, character: b?.type === "dialogue" ? b.character : b?.type === "onscreen_text" ? "ON SCREEN" : null, order: idx };
  });
  lines.sort((a, b) => a.episode_number - b.episode_number || a.order - b.order);
  return { series: s, localization: loc, lines };
}

export async function updateLine(actor: Actor, locId: string, lineId: string, raw: unknown, database: DB = defaultDb()) {
  const input = updateLineInput.parse(raw);
  const loc = await locInWorkspace(database, actor.workspaceId, locId);
  if (!/^[0-9a-f-]{36}$/i.test(lineId)) throw new AppError("NOT_FOUND", "Line not found");
  const [line] = await database.select().from(translatedLines).where(and(eq(translatedLines.id, lineId), eq(translatedLines.localization_id, loc.id)));
  if (!line) throw new AppError("NOT_FOUND", "Line not found");
  let patch: Partial<typeof translatedLines.$inferInsert> = {};
  if (input.action === "note") {
    if (!can({ role: actor.role }, "comment")) throw new AppError("FORBIDDEN", "You can't comment");
    patch = { notes: input.notes ?? null };
  } else if (input.action === "edit") {
    if (!can({ role: actor.role }, "localize")) throw new AppError("FORBIDDEN", "You can't edit translations");
    const text = (input.target_text ?? "").normalize("NFC").trim();
    const keepGlossary = line.flags.includes("glossary_missing") && text === line.target_text;
    const flags = lineFlags({ source: line.source_text, target: text, targetScript: languageConfig(loc.target_language).script, glossaryMissing: keepGlossary });
    patch = { target_text: text || null, flags, status: "edited", ...(text !== line.target_text ? { edited_at: new Date() } : {}) };
  } else {
    if (!can({ role: actor.role }, "approve_translation")) throw new AppError("FORBIDDEN", "You can't approve translations");
    if (input.action === "approve" && !line.target_text) throw new AppError("CONFLICT", "Nothing to approve yet");
    patch = { status: input.action === "approve" ? "approved" : line.flags.length ? "flagged" : "edited" };
  }
  const [row] = await database.update(translatedLines).set(patch).where(eq(translatedLines.id, line.id)).returning();
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: `translation.${input.action}`, target: { type: "translated_line", id: line.id } }, database);
  return row;
}

/** One click per episode: approve every line that has text and no flags. */
export async function approveUnflagged(actor: Actor, locId: string, episodeId: string, database: DB = defaultDb()) {
  if (!can({ role: actor.role }, "approve_translation")) throw new AppError("FORBIDDEN", "You can't approve translations");
  const loc = await locInWorkspace(database, actor.workspaceId, locId);
  const rows = await database
    .update(translatedLines)
    .set({ status: "approved" })
    .where(
      and(
        eq(translatedLines.localization_id, loc.id),
        eq(translatedLines.episode_id, episodeId),
        inArray(translatedLines.status, ["draft", "edited"]),
        sql`cardinality(${translatedLines.flags}) = 0`,
        sql`${translatedLines.target_text} is not null`,
      ),
    )
    .returning({ id: translatedLines.id });
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "translation.approve_unflagged", target: { type: "localization", id: loc.id }, payload: { episode_id: episodeId, approved: rows.length } }, database);
  return { approved: rows.length };
}

// ---------------------------------------------------------------------------
// Subtitles
// ---------------------------------------------------------------------------

/**
 * Timing for each dialogue block. Priority: dub timings (Prompt 14) when given, else
 * estimated from the script (est_ms, 2 s per action), cumulative from 0.
 */
export function estimatedTimings(blocks: Block[]): Map<string, { start_ms: number; end_ms: number }> {
  const out = new Map<string, { start_ms: number; end_ms: number }>();
  let t = 0;
  for (const b of blocks) {
    if (b.type === "dialogue") {
      const d = b.est_ms ?? 2000;
      out.set(b.id, { start_ms: t, end_ms: t + d });
      t += d;
    } else if (b.type === "action") t += ACTION_BLOCK_MS;
    else if (b.type === "onscreen_text") t += ONSCREEN_BLOCK_MS;
  }
  return out;
}

export async function episodeSubtitles(
  workspaceId: string,
  locId: string,
  episodeId: string,
  rawOpts: unknown,
  deps: { database?: DB; translator?: MachineTranslator | null; timings?: Map<string, { start_ms: number; end_ms: number }> } = {},
) {
  const database = deps.database ?? defaultDb();
  const opts: SrtExportOptions = srtOptionsInput.parse(rawOpts ?? {});
  const loc = await locInWorkspace(database, workspaceId, locId);
  const [ws] = await database.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const blocks = (await currentContent(database, episodeId))?.blocks ?? [];
  const timings = deps.timings ?? estimatedTimings(blocks);
  const lines = await database.select().from(translatedLines).where(and(eq(translatedLines.localization_id, loc.id), eq(translatedLines.episode_id, episodeId)));
  const byBlock = new Map(lines.map((l) => [l.block_id, l]));
  const chars = await database.select({ id: charactersTable.id, name_native: charactersTable.name_native, name_roman: charactersTable.name_roman }).from(charactersTable).where(eq(charactersTable.series_id, loc.series_id));
  const speakerName = (b: Extract<Block, { type: "dialogue" }>) => {
    const c = chars.find((x) => x.id === b.character_id) ?? chars.find((x) => x.name_roman === b.character || x.name_native === b.character);
    if (opts.roman) return c?.name_roman ?? b.character;
    return (c && loc.name_map?.[`c:${c.id}`]) ?? b.character;
  };
  const script = opts.roman ? "Latn" : languageConfig(loc.target_language).script;
  const srtOpts: SrtOptions = {
    maxLines: 2,
    maxChars: subtitleLineLimit(script, ws?.settings?.subtitle_line_limits),
    minMs: 1000,
    maxMs: 6000,
    cpsCap: readingSpeedCap(opts.roman ? "en-IN" : loc.target_language, ws?.settings?.reading_speeds),
  };
  const timed: TimedLine[] = [];
  let missing = 0;
  for (const b of blocks) {
    if (b.type !== "dialogue") continue;
    const l = byBlock.get(b.id);
    const tm = timings.get(b.id);
    if (!l || l.status !== "approved" || !l.target_text || !tm) {
      missing++;
      continue;
    }
    let text = l.target_text;
    if (opts.roman && languageConfig(loc.target_language).script !== "Latn") {
      if (!deps.translator) throw new AppError("CONFLICT", "Roman subtitles need the transliteration service");
      text = await deps.translator.transliterate({ text, source: sarvamCode(loc.target_language), target: "en-IN" });
    }
    const speaker = speakerName(b);
    timed.push({ text, start_ms: tm.start_ms, end_ms: tm.end_ms, speaker, prefix_speaker: opts.speaker_prefix || /\b(V\.?O\.?|O\.?S\.?)\b/i.test(b.parenthetical ?? "") });
  }
  const cues = buildCues(timed, srtOpts);
  const srt = toSrt(cues, { bom: opts.bom, crlf: opts.crlf });
  const font = LANGUAGES.find((l) => l.script === script)?.font ?? "Noto Sans";
  return { srt, ass: toAss(cues, { font, title: `Episode subtitles (${loc.target_language})` }), errors: validateSrt(srt, srtOpts), missing, cues: cues.length };
}

export interface SrtJob {
  workspaceId: string;
  userId: string;
  localizationId: string;
  episodeIds?: string[];
  options: unknown;
}

/** Job 'loc.srt': per-episode .srt + .ass in a zip, stored as a media asset. */
export async function exportSubtitles(job: SrtJob, deps: LocDeps) {
  const database = deps.database ?? defaultDb();
  const loc = await locInWorkspace(database, job.workspaceId, job.localizationId);
  const eps = await database
    .selectDistinct({ id: episodes.id, number: episodes.number })
    .from(translatedLines)
    .innerJoin(episodes, eq(episodes.id, translatedLines.episode_id))
    .where(and(eq(translatedLines.localization_id, loc.id), job.episodeIds?.length ? inArray(episodes.id, job.episodeIds) : sql`true`))
    .orderBy(asc(episodes.number));
  if (!eps.length) throw new AppError("CONFLICT", "No episodes to export");
  const zip = new JSZip();
  const report: { episode: number; cues: number; errors: number; missing: number }[] = [];
  for (const [i, e] of eps.entries()) {
    const sub = await episodeSubtitles(job.workspaceId, loc.id, e.id, job.options, { database, translator: deps.translator });
    const n = String(e.number).padStart(3, "0");
    zip.file(`ep${n}_${loc.target_language}.srt`, sub.srt);
    zip.file(`ep${n}_${loc.target_language}.ass`, sub.ass);
    report.push({ episode: e.number, cues: sub.cues, errors: sub.errors.length, missing: sub.missing });
    await deps.onProgress?.(((i + 1) / eps.length) * 90);
  }
  zip.file("report.json", JSON.stringify({ localization_id: loc.id, language: loc.target_language, ai_assisted: true, episodes: report }, null, 2));
  const body = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const assetId = randomUUID();
  const filename = `subtitles_${loc.target_language}_ep${eps[0].number}-${eps.at(-1)!.number}.zip`;
  const key = assetKey(job.workspaceId, "subtitles", assetId, filename);
  await (deps.storage ?? defaultStorage()).put(key, body, "application/zip");
  const s = await getSeries(job.workspaceId, loc.series_id, database);
  await database.insert(mediaAssets).values({
    id: assetId,
    workspace_id: job.workspaceId,
    series_id: s.id,
    kind: "zip",
    storage_key: key,
    mime: "application/zip",
    bytes: body.length,
    checksum_sha256: createHash("sha256").update(body).digest("hex"),
    language: loc.target_language,
    metadata: { ai_assisted: true, export_kind: "srt", filename, localization_id: loc.id, episodes: eps.map((e) => e.number), report },
  });
  await audit({ workspaceId: job.workspaceId, actorId: job.userId, action: "export.srt", target: { type: "media_asset", id: assetId }, payload: { localization_id: loc.id, episodes: eps.length } }, database);
  await deps.onProgress?.(100);
  return { asset_id: assetId, filename, report };
}

/** The live translator (Sarvam) when a key is configured. */
export async function defaultTranslator(): Promise<MachineTranslator | null> {
  const { env } = await import("./env");
  const { sarvamProvider } = await import("./llm/providers/sarvam");
  const key = env().SARVAM_API_KEY;
  return key ? sarvamProvider(key) : null;
}
