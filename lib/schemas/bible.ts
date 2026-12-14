/** Series bible section schemas (client-safe). Stored in bibles.sections (jsonb). */
import { z } from "zod";

const str = (max = 2000) => z.string().trim().min(1).max(max);

export const premiseSchema = z.object({
  logline_options: z.array(str(400)).length(3),
  premise: str(3000),
  hook_of_series: str(800),
  tone: str(400),
});

export const relationshipSchema = z.object({ to: str(120), kind: str(120) });

export const characterSchema = z.object({
  name_native: str(120),
  name_roman: str(120),
  archetype: str(200),
  age: z.number().int().min(0).max(120),
  gender: str(40),
  want: str(600),
  need: str(600),
  secret: str(600),
  speech_style: str(600),
  catchphrase: z.string().trim().max(200).optional().nullable(),
  relationships: z.array(relationshipSchema).default([]),
});
export const charactersSchema = z.array(characterSchema).min(4).max(12);

export const worldArcSchema = z.object({
  world_rules: z.array(str(600)).min(1),
  acts: z
    .array(
      z.object({
        act: z.number().int().min(1).max(4),
        summary: str(2000),
        episode_range_hint: str(60),
      }),
    )
    .length(4),
  midpoint_reversal: str(1500),
  finale: str(1500),
});

export const twistSchema = z.object({
  id: str(40),
  description: str(1000),
  reveal_episode_hint: z.number().int().min(1).max(200),
  setup_needed: str(1000),
});
export const twistsSchema = z.array(twistSchema).min(1);

export const GLOSSARY_KINDS = ["name", "place", "term", "catchphrase"] as const;
export const glossaryEntrySchema = z.object({
  term_native: str(200),
  term_roman: z.string().trim().max(200).optional().nullable(),
  kind: z.enum(GLOSSARY_KINDS),
  do_not_translate: z.boolean(),
});
export const glossarySchema = z.array(glossaryEntrySchema);

export const adaptationNotesSchema = z.object({
  source_format: str(300),
  changes: z.array(str(600)),
});

export const BIBLE_SECTION_KEYS = ["premise", "characters", "world_arc", "twists", "glossary"] as const;
export type BibleSectionKey = (typeof BIBLE_SECTION_KEYS)[number];
/** The generation chain order. consistency runs last and only reports. */
export const BIBLE_CHAIN = [...BIBLE_SECTION_KEYS, "consistency"] as const;
export type BibleChainStep = (typeof BIBLE_CHAIN)[number];

export const SECTION_LABELS: Record<BibleChainStep | "adaptation_notes", string> = {
  premise: "Premise",
  characters: "Characters",
  world_arc: "World & Arc",
  twists: "Twists",
  glossary: "Glossary",
  consistency: "Consistency check",
  adaptation_notes: "Adaptation notes",
};

export const consistencyIssueSchema = z.object({
  section: z.enum(BIBLE_SECTION_KEYS),
  description: str(1000),
  fix_suggestion: str(1000),
  severity: z.enum(["low", "medium", "high"]).default("medium"),
});
export const consistencySchema = z.object({ issues: z.array(consistencyIssueSchema) });

export const SECTION_SCHEMAS = {
  premise: premiseSchema,
  characters: charactersSchema,
  world_arc: worldArcSchema,
  twists: twistsSchema,
  glossary: glossarySchema,
} as const;

/** What the LLM returns for each chain step (premise may also carry adaptation notes). */
export const STEP_OUTPUT_SCHEMAS = {
  premise: premiseSchema.extend({ adaptation_notes: adaptationNotesSchema.optional().nullable() }),
  characters: z.object({ characters: charactersSchema }),
  world_arc: worldArcSchema,
  twists: z.object({ twists: twistsSchema }),
  glossary: z.object({ glossary: glossarySchema }),
  consistency: consistencySchema,
} as const;

export const bibleSectionsSchema = z.object({
  premise: premiseSchema.optional(),
  characters: charactersSchema.optional(),
  world_arc: worldArcSchema.optional(),
  twists: twistsSchema.optional(),
  glossary: glossarySchema.optional(),
  adaptation_notes: adaptationNotesSchema.optional().nullable(),
  consistency: consistencySchema.extend({ checked_at: z.string().optional() }).optional(),
});
export type BibleSections = z.infer<typeof bibleSectionsSchema>;
export type Premise = z.infer<typeof premiseSchema>;
export type BibleCharacter = z.infer<typeof characterSchema>;
export type WorldArc = z.infer<typeof worldArcSchema>;
export type Twist = z.infer<typeof twistSchema>;
export type GlossaryEntry = z.infer<typeof glossaryEntrySchema>;
export type ConsistencyIssue = z.infer<typeof consistencyIssueSchema>;

export const patchBibleInput = z.object({
  sections: bibleSectionsSchema.partial(),
  locked_sections: z.array(z.enum(BIBLE_SECTION_KEYS)).optional(),
  /** Optimistic concurrency: the version the client edited. */
  version: z.number().int().positive().optional(),
});

export const generateBibleInput = z.object({
  sections: z.array(z.enum(BIBLE_SECTION_KEYS)).optional(),
});

export const regenerateSectionInput = z.object({
  instructions: z.string().trim().max(2000).optional(),
});
