/** Editor, versions, comments, workflow and review-link inputs (client-safe). */
import { z } from "zod";
import { blockSchema } from "./script";

export const saveVersionInput = z.object({
  blocks: z.array(blockSchema).min(1).max(400),
  label: z.string().trim().max(80).optional(),
  /** The version the editor started from: refuses to save over a newer one unless forced. */
  base_version_id: z.uuid().nullable().optional(),
  force: z.boolean().optional(),
});

export const labelVersionInput = z.object({ label: z.string().trim().max(80).nullable() });

export const REWRITE_PRESETS = {
  punchier: "Make these lines punchier: shorter, sharper, more dramatic. Keep meaning and speakers.",
  colloquial: "Make these lines more colloquial, the way people really speak today in this setting. Avoid bookish words.",
  shorter: "Make these lines about 30% shorter without losing the plot point.",
  cliffhanger: "Rewrite these lines into a stronger cliffhanger: end on an unresolved threat, reveal or question.",
} as const;
export type RewritePreset = keyof typeof REWRITE_PRESETS;

export const rewriteSelectionInput = z
  .object({
    block_ids: z.array(z.string().min(1).max(40)).min(1).max(40),
    preset: z.enum(Object.keys(REWRITE_PRESETS) as [RewritePreset, ...RewritePreset[]]).optional(),
    instruction: z.string().trim().min(3).max(500).optional(),
    /** Unsaved editor blocks (the selection may not be saved yet). */
    blocks: z.array(blockSchema).min(1).max(400),
  })
  .refine((v) => v.preset || v.instruction, { message: "Choose an action or write an instruction" });

export const commentInput = z.object({
  body: z.string().trim().min(1).max(4000),
  block_id: z.string().max(40).nullable().optional(),
  quote: z.string().trim().max(500).nullable().optional(),
  parent_id: z.uuid().nullable().optional(),
  mentions: z.array(z.uuid()).max(20).optional(),
});

export const resolveCommentInput = z.object({ resolved: z.boolean() });

export const WORKFLOW_ACTIONS = ["submit", "approve", "request_changes", "reopen"] as const;
export const workflowInput = z.object({
  action: z.enum(WORKFLOW_ACTIONS),
  comment: z.string().trim().max(4000).optional(),
  version_id: z.uuid().optional(),
});

export const lockInput = z.object({ takeover: z.boolean().optional() });

export const reviewLinkInput = z.object({
  expires_in_days: z.number().int().min(1).max(30),
  episodes: z.array(z.uuid()).min(1).max(200),
});

export const guestOpenInput = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.email().max(200),
});

export const guestCommentInput = guestOpenInput.extend({
  episode_id: z.uuid(),
  body: z.string().trim().min(1).max(4000),
  block_id: z.string().max(40).nullable().optional(),
  quote: z.string().trim().max(500).nullable().optional(),
});

export const markReadInput = z.object({ ids: z.array(z.uuid()).max(200).optional(), all: z.boolean().optional() });
