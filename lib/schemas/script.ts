/** Script content model (client-safe). See SCRIPT CONTENT MODEL in CLAUDE.md. */
import { z } from "zod";

const text = (max = 2000) => z.string().trim().min(1).max(max);
const id = z.string().min(1).max(40);

export const sceneBlock = z.object({ id, type: z.literal("scene"), text: text(300) });
export const actionBlock = z.object({ id, type: z.literal("action"), text: text() });
export const dialogueBlock = z.object({
  id,
  type: z.literal("dialogue"),
  character_id: z.string().nullable().optional(),
  character: text(120),
  parenthetical: z.string().trim().max(120).nullable().optional(),
  text: text(),
  est_ms: z.number().int().min(0).optional(),
});
export const onscreenBlock = z.object({ id, type: z.literal("onscreen_text"), text: text(300) });
export const hookMarker = z.object({ id, type: z.literal("hook_marker") });
export const cliffhangerMarker = z.object({ id, type: z.literal("cliffhanger_marker") });

export const blockSchema = z.discriminatedUnion("type", [sceneBlock, actionBlock, dialogueBlock, onscreenBlock, hookMarker, cliffhangerMarker]);
export type Block = z.infer<typeof blockSchema>;
export type DialogueBlock = z.infer<typeof dialogueBlock>;

export const scriptContentSchema = z.object({
  blocks: z.array(blockSchema).min(1),
  language: z.string(),
  script: z.string(),
  est_total_ms: z.number().int().min(0),
});
export type ScriptContent = z.infer<typeof scriptContentSchema>;

/** What the model returns: blocks only (ids optional; we assign them). */
const draftBlock = z.discriminatedUnion("type", [
  sceneBlock.extend({ id: id.optional() }),
  actionBlock.extend({ id: id.optional() }),
  dialogueBlock.extend({ id: id.optional() }),
  onscreenBlock.extend({ id: id.optional() }),
  hookMarker.extend({ id: id.optional() }),
  cliffhangerMarker.extend({ id: id.optional() }),
]);
export type DraftBlock = z.infer<typeof draftBlock>;
export const draftOutputSchema = z.object({ blocks: z.array(draftBlock).min(3) });
/** A rewritten selection may be a single line. */
export const selectionOutputSchema = z.object({ blocks: z.array(draftBlock).min(1) });

export const continuityOutputSchema = z.object({
  issues: z.array(z.object({ block_id: z.string(), issue: text(600), fix: text(600) })),
});
export type ContinuityIssue = z.infer<typeof continuityOutputSchema>["issues"][number];

export const summaryOutputSchema = z.object({ summary: text(1200) });

export const generateDraftInput = z.object({ episode_ids: z.array(z.uuid()).min(1).max(100) });
