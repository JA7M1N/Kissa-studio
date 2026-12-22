/** Script Doctor input/output schemas (client-safe). */
import { z } from "zod";
import { DIMENSION_KEYS, type DimensionKey } from "../eval/rubric";

const score = z.number().min(0).max(10);
const dimensionScore = z.object({
  score,
  reason: z.string().trim().min(1).max(800),
  evidence_block_id: z.string().max(40).nullable().optional(),
});

export const lineCommentSchema = z.object({
  block_id: z.string().min(1).max(40),
  severity: z.enum(["info", "warn", "critical"]),
  comment: z.string().trim().min(1).max(800),
  suggested_text: z.string().trim().max(2000).nullable().optional(),
});
export type LineComment = z.infer<typeof lineCommentSchema>;

export const episodeEvalSchema = z.object({
  scores: z.object(Object.fromEntries(DIMENSION_KEYS.map((k) => [k, dimensionScore])) as Record<DimensionKey, typeof dimensionScore>),
  line_comments: z.array(lineCommentSchema).max(60),
  top_3_fixes: z.array(z.string().trim().min(1).max(400)).min(1).max(3),
});
export type EpisodeEval = z.infer<typeof episodeEvalSchema>;

/** A line comment as stored, with its review state. */
export type StoredLineComment = LineComment & { id: string; status: "open" | "accepted" | "dismissed" };

export const seriesEvalSchema = z.object({
  retention_risks: z.array(z.object({ episode_range: z.string().trim().min(1).max(40), reason: z.string().trim().min(1).max(600) })).max(20),
  pacing_notes: z.string().trim().min(1).max(2000),
  paywall_assessment: z.string().trim().min(1).max(2000),
  character_arc_notes: z.string().trim().min(1).max(2000),
  genre_fit_notes: z.string().trim().min(1).max(2000),
  overall: z.string().trim().min(1).max(2000),
});
export type SeriesEval = z.infer<typeof seriesEvalSchema>;

export const hookcheckSchema = z.object({
  hook: z.object({ score, reason: z.string().trim().min(1).max(600) }),
  cliffhanger: z.object({ score, reason: z.string().trim().min(1).max(600) }),
  top_3_fixes: z.array(z.string().trim().min(1).max(400)).min(1).max(3),
});
export type HookCheck = z.infer<typeof hookcheckSchema>;

export const humanScoresInput = z.object({
  scores: z.object(Object.fromEntries(DIMENSION_KEYS.map((k) => [k, z.number().int().min(0).max(10)])) as Record<DimensionKey, z.ZodNumber>),
  note: z.string().trim().max(1000).optional(),
});

export const commentActionInput = z.object({ action: z.enum(["accept", "dismiss"]) });
