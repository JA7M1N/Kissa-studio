import "server-only";
import { and, eq, notInArray, sql } from "drizzle-orm";
import type { z } from "zod";
import { bibles, characters, glossaryTerms, series, voiceCastings } from "@/db/schema";
import type { Bible } from "@/db/types";
import {
  BIBLE_SECTION_KEYS,
  bibleSectionsSchema,
  generateBibleInput,
  patchBibleInput,
  regenerateSectionInput,
  STEP_OUTPUT_SCHEMAS,
  type BibleChainStep,
  type BibleSectionKey,
  type BibleSections,
} from "@/lib/schemas/bible";
import { describeContentRules, describeRegister, LANGUAGE_LABELS, type Register } from "@/lib/series-options";
import { genreLabel, tropeLabel } from "@/lib/tropes";
import { audit } from "./audit";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";
import type { Gateway } from "./llm/gateway";
import { prompts as defaultPrompts, type PromptVars } from "./llm/promptRegistry";
import { getSeries, type SeriesWithFormat } from "./series";

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
type Executor = DB | Tx;

interface Actor {
  userId: string;
}

export async function getBible(seriesId: string, database: Executor = defaultDb()): Promise<Bible> {
  const [row] = await database.select().from(bibles).where(eq(bibles.series_id, seriesId)).limit(1);
  if (row) return row;
  const [created] = await database
    .insert(bibles)
    .values({ series_id: seriesId, sections: {} })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [again] = await database.select().from(bibles).where(eq(bibles.series_id, seriesId)).limit(1);
  return again;
}

export function sectionsOf(bible: Pick<Bible, "sections">): BibleSections {
  const parsed = bibleSectionsSchema.safeParse(bible.sections ?? {});
  return parsed.success ? parsed.data : (bible.sections as BibleSections);
}

/**
 * Mirror the bible's characters and glossary into their tables (used by scripts,
 * casting and translation). Characters are matched by roman name, glossary by native
 * term. Characters removed from the bible are deleted unless a voice is cast for them.
 */
export async function syncBibleTables(tx: Executor, seriesId: string, sections: BibleSections) {
  if (sections.characters) {
    const existing = await tx.select().from(characters).where(eq(characters.series_id, seriesId));
    const byName = new Map(existing.map((c) => [c.name_roman.trim().toLowerCase(), c]));
    const keep: string[] = [];
    for (const [i, c] of sections.characters.entries()) {
      const values = {
        name_native: c.name_native,
        name_roman: c.name_roman,
        archetype: c.archetype,
        age: c.age,
        gender: c.gender,
        want: c.want,
        need: c.need,
        secret: c.secret,
        speech_style: c.speech_style,
        relationships: c.relationships,
        sort: i,
      };
      const hit = byName.get(c.name_roman.trim().toLowerCase());
      if (hit) {
        await tx.update(characters).set(values).where(eq(characters.id, hit.id));
        keep.push(hit.id);
      } else {
        const [row] = await tx
          .insert(characters)
          .values({ series_id: seriesId, ...values })
          .returning({ id: characters.id });
        keep.push(row.id);
      }
    }
    const cast = await tx
      .select({ id: voiceCastings.character_id })
      .from(voiceCastings)
      .where(eq(voiceCastings.series_id, seriesId));
    const protect = [...keep, ...cast.map((c) => c.id)];
    await tx
      .delete(characters)
      .where(
        protect.length
          ? and(eq(characters.series_id, seriesId), notInArray(characters.id, protect))
          : eq(characters.series_id, seriesId),
      );
  }
  if (sections.glossary) {
    const existing = await tx.select().from(glossaryTerms).where(eq(glossaryTerms.series_id, seriesId));
    const byTerm = new Map(existing.map((g) => [g.term_native, g]));
    const keep: string[] = [];
    const seen = new Set<string>();
    for (const g of sections.glossary) {
      if (seen.has(g.term_native)) continue;
      seen.add(g.term_native);
      const values = {
        term_native: g.term_native,
        term_roman: g.term_roman ?? null,
        kind: g.kind,
        do_not_translate: g.do_not_translate,
      };
      const hit = byTerm.get(g.term_native);
      if (hit) {
        await tx.update(glossaryTerms).set(values).where(eq(glossaryTerms.id, hit.id));
        keep.push(hit.id);
      } else {
        const [row] = await tx
          .insert(glossaryTerms)
          .values({ series_id: seriesId, ...values })
          .returning({ id: glossaryTerms.id });
        keep.push(row.id);
      }
    }
    await tx
      .delete(glossaryTerms)
      .where(
        keep.length
          ? and(eq(glossaryTerms.series_id, seriesId), notInArray(glossaryTerms.id, keep))
          : eq(glossaryTerms.series_id, seriesId),
      );
  }
}

/** Human edit of the bible (PATCH). Bumps the version and mirrors characters/glossary. */
export async function patchBible(
  actor: Actor,
  workspaceId: string,
  seriesId: string,
  raw: unknown,
  database: DB = defaultDb(),
): Promise<Bible> {
  const input = patchBibleInput.parse(raw);
  await getSeries(workspaceId, seriesId, database);
  return database.transaction(async (tx) => {
    await getBible(seriesId, tx);
    const [current] = await tx.select().from(bibles).where(eq(bibles.series_id, seriesId)).for("update");
    if (input.version && input.version !== current.version) {
      throw new AppError("CONFLICT", "Someone else changed this bible. Reload to see their changes.");
    }
    const nextLocked = input.locked_sections ?? (current.locked_sections as BibleSectionKey[]);
    const edited = Object.keys(input.sections).filter((k) => (BIBLE_SECTION_KEYS as readonly string[]).includes(k));
    const blocked = edited.filter(
      (k) => current.locked_sections.includes(k) && nextLocked.includes(k as BibleSectionKey),
    );
    if (blocked.length) throw new AppError("CONFLICT", `Unlock ${blocked.join(", ")} before editing`);
    const merged: BibleSections = { ...(current.sections as BibleSections), ...input.sections };
    const [row] = await tx
      .update(bibles)
      .set({ sections: merged, locked_sections: nextLocked, version: current.version + 1 })
      .where(eq(bibles.id, current.id))
      .returning();
    await syncBibleTables(tx, seriesId, input.sections as BibleSections);
    if (input.sections.premise) await maybeSetLogline(tx, seriesId, merged);
    await audit(
      {
        workspaceId,
        actorId: actor.userId,
        action: "bible.updated",
        target: { type: "series", id: seriesId },
        payload: {
          sections: edited,
          locked_sections: nextLocked,
          version: row.version,
        },
      },
      tx,
    );
    return row;
  });
}

async function maybeSetLogline(tx: Executor, seriesId: string, s: BibleSections) {
  const first = s.premise?.logline_options?.[0];
  if (!first) return;
  await tx
    .update(series)
    .set({ logline: first })
    .where(and(eq(series.id, seriesId), sql`${series.logline} is null`));
}

// ---------------------------------------------------------------------------
// Generation chain
// ---------------------------------------------------------------------------

export interface BibleJobData {
  workspaceId: string;
  seriesId: string;
  userId: string;
  /** Sections to (re)generate; default all. Locked ones are always skipped. */
  sections?: BibleSectionKey[];
  instructions?: string;
}

export interface ChainDeps {
  gateway: Pick<Gateway, "generateStructured">;
  database?: DB;
  prompts?: { render: (feature: string, vars: PromptVars) => { id: string; version: string; system: string; user: string } };
  onStep?: (step: BibleChainStep, index: number, total: number) => Promise<void> | void;
}

const json = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v, null, 1));

/** Variables shared by every bible prompt. */
export function bibleVars(s: SeriesWithFormat): PromptVars {
  const f = s.format;
  return {
    episode_count: f.episode_count,
    episode_seconds_min: f.episode_seconds_min,
    episode_seconds_max: f.episode_seconds_max,
    free_episodes: f.free_episodes,
    paywall_episode: f.paywall_episode,
    paywall_minus_one: f.paywall_episode - 1,
    midpoint_episode: Math.round(f.episode_count / 2),
    min_twists: Math.max(2, Math.ceil(f.episode_count / 8)),
    language_label: LANGUAGE_LABELS[s.language] ?? s.language,
    register_description: describeRegister(s.language, s.register as Register, s.script_system),
    content_rules: describeContentRules(s.content_rules),
    adapt_from: s.adapt_from ?? null,
    concept: s.concept ?? s.logline ?? "",
    genre: genreLabel(s.genre),
    tropes: s.tropes.length ? s.tropes.map(tropeLabel).join(", ") : "none chosen",
  };
}

function stepVars(step: BibleChainStep, sections: BibleSections, instructions: string | null): PromptVars {
  const bibleOnly: BibleSections = { ...sections };
  delete bibleOnly.consistency;
  const current = step === "consistency" ? undefined : (sections as Record<string, unknown>)[step];
  return {
    instructions,
    premise_json: json(sections.premise),
    characters_json: json(sections.characters),
    world_arc_json: json(sections.world_arc),
    current_json: instructions ? json(current) : null,
    bible_json: json(bibleOnly),
  };
}

/** Steps to run for a request: requested (or all) sections minus locked, in chain order, then consistency. */
export function planSteps(requested: readonly BibleSectionKey[] | undefined, locked: readonly string[]): BibleChainStep[] {
  const want = new Set<string>(requested?.length ? requested : BIBLE_SECTION_KEYS);
  const steps: BibleChainStep[] = BIBLE_SECTION_KEYS.filter((k) => want.has(k) && !locked.includes(k));
  return [...steps, "consistency"];
}

/**
 * Run premise → characters → world_arc → twists → glossary → consistency for a series,
 * skipping locked sections and feeding earlier sections as context. Each step is saved
 * as it finishes; the lock is re-checked under a row lock at save time, so a section
 * locked mid-run is never overwritten.
 */
export async function runBibleChain(data: BibleJobData, deps: ChainDeps) {
  const database = deps.database ?? defaultDb();
  const registry = deps.prompts ?? defaultPrompts();
  const s = await getSeries(data.workspaceId, data.seriesId, database);
  const bible = await getBible(s.id, database);
  const steps = planSteps(data.sections, bible.locked_sections);
  const base = bibleVars(s);
  let sections = sectionsOf(bible);
  const done: BibleChainStep[] = [];
  const skipped: BibleChainStep[] = [];

  for (const [i, step] of steps.entries()) {
    await deps.onStep?.(step, i, steps.length);
    const instructions = step === "consistency" ? null : (data.instructions?.trim() || null);
    const rendered = registry.render(`bible.${step}`, { ...base, ...stepVars(step, sections, instructions) });
    const schema = STEP_OUTPUT_SCHEMAS[step] as z.ZodType<unknown>;
    const { data: out } = await deps.gateway.generateStructured(
      {
        feature: `bible.${step}`,
        system: rendered.system,
        messages: [{ role: "user", content: rendered.user }],
        maxTokens: step === "characters" || step === "twists" ? 6000 : 4000,
        temperature: step === "consistency" ? 0.2 : 0.8,
        jsonMode: true,
        language: s.language,
        workspaceId: data.workspaceId,
        userId: data.userId,
        promptId: rendered.id,
        promptVersion: rendered.version,
      },
      schema,
    );
    const patch = toSectionPatch(step, out);
    const saved = await database.transaction(async (tx) => {
      const [cur] = await tx.select().from(bibles).where(eq(bibles.id, bible.id)).for("update");
      const lockedNow = step !== "consistency" && cur.locked_sections.includes(step);
      if (lockedNow) return { row: cur, wrote: false };
      const merged: BibleSections = { ...(cur.sections as BibleSections), ...patch };
      const [row] = await tx
        .update(bibles)
        .set({ sections: merged, version: cur.version + 1 })
        .where(eq(bibles.id, cur.id))
        .returning();
      if (step === "characters" || step === "glossary") await syncBibleTables(tx, s.id, patch);
      if (step === "premise") await maybeSetLogline(tx, s.id, merged);
      return { row, wrote: true };
    });
    sections = sectionsOf(saved.row);
    (saved.wrote ? done : skipped).push(step);
  }

  await audit(
    {
      workspaceId: data.workspaceId,
      actorId: data.userId,
      action: "bible.generated",
      target: { type: "series", id: s.id },
      payload: { steps: done, skipped, instructions: data.instructions ?? null },
    },
    database,
  );
  return { steps: done, skipped, issues: sections.consistency?.issues.length ?? 0 };
}

function toSectionPatch(step: BibleChainStep, out: unknown): BibleSections {
  switch (step) {
    case "premise": {
      const { adaptation_notes, ...premise } = out as z.infer<(typeof STEP_OUTPUT_SCHEMAS)["premise"]>;
      return adaptation_notes ? { premise, adaptation_notes } : { premise };
    }
    case "characters":
      return { characters: (out as { characters: BibleSections["characters"] }).characters };
    case "world_arc":
      return { world_arc: out as BibleSections["world_arc"] };
    case "twists":
      return { twists: (out as { twists: BibleSections["twists"] }).twists };
    case "glossary":
      return { glossary: (out as { glossary: BibleSections["glossary"] }).glossary };
    case "consistency":
      return {
        consistency: {
          issues: (out as { issues: NonNullable<BibleSections["consistency"]>["issues"] }).issues,
          checked_at: new Date().toISOString(),
        },
      };
  }
}

/** Validate a generate request and build the job payload. */
export function bibleJobData(
  ctx: { workspaceId: string; seriesId: string; userId: string },
  raw: unknown,
  section?: string,
): BibleJobData {
  if (section !== undefined) {
    if (!(BIBLE_SECTION_KEYS as readonly string[]).includes(section)) {
      throw new AppError("NOT_FOUND", "Unknown bible section");
    }
    const { instructions } = regenerateSectionInput.parse(raw ?? {});
    return { ...ctx, sections: [section as BibleSectionKey], instructions };
  }
  const { sections } = generateBibleInput.parse(raw ?? {});
  return { ...ctx, sections };
}

/** Refuse a single-section regenerate on a locked section (the chain would skip it silently). */
export async function assertNotLocked(seriesId: string, section: string, database: DB = defaultDb()) {
  const b = await getBible(seriesId, database);
  if (b.locked_sections.includes(section)) {
    throw new AppError("CONFLICT", "That section is locked. Unlock it to regenerate.");
  }
}


/** Compact plain-text bible for downstream prompts (beats, scripts, evaluation). */
export function bibleSummary(s: BibleSections, maxChars = 6000): string {
  const lines: string[] = [];
  if (s.premise) {
    lines.push(`LOGLINE: ${s.premise.logline_options[0]}`, `PREMISE: ${s.premise.premise}`, `SERIES HOOK: ${s.premise.hook_of_series}`, `TONE: ${s.premise.tone}`);
  }
  if (s.characters?.length) {
    lines.push("CHARACTERS:");
    for (const c of s.characters) {
      lines.push(`- ${c.name_roman} (${c.name_native}), ${c.age}, ${c.archetype}. Wants: ${c.want}. Secret: ${c.secret}. Speech: ${c.speech_style}`);
    }
  }
  if (s.world_arc) {
    lines.push("WORLD RULES: " + s.world_arc.world_rules.join(" | "));
    for (const a of s.world_arc.acts) lines.push(`ACT ${a.act} (eps ${a.episode_range_hint}): ${a.summary}`);
    lines.push(`MIDPOINT: ${s.world_arc.midpoint_reversal}`, `FINALE: ${s.world_arc.finale}`);
  }
  if (s.twists?.length) {
    lines.push("TWISTS:");
    for (const t of s.twists) lines.push(`- ${t.id} (reveal ~ep ${t.reveal_episode_hint}): ${t.description} Setup: ${t.setup_needed}`);
  }
  const text = lines.join("\n");
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}
