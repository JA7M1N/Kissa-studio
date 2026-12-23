/** Beat planner schemas (client-safe). */
import { z } from "zod";

export const HOOK_TYPES = ["visual", "line", "action", "mystery", "shock"] as const;
export const CLIFFHANGER_TYPES = ["reveal", "threat", "decision", "arrival", "twist", "emotional", "cut_mid_action"] as const;
export const ARC_ROLES = [
  "setup",
  "dropoff_guard",
  "escalation",
  "paywall_halfreveal",
  "midpoint",
  "climax",
  "finale",
  "breather",
] as const;
export type ArcRole = (typeof ARC_ROLES)[number];
export type CliffhangerType = (typeof CLIFFHANGER_TYPES)[number];

const str = (max = 1000) => z.string().trim().min(1).max(max);

export const beatSchema = z.object({
  number: z.number().int().min(1).max(200),
  title: str(120),
  hook: z.object({ type: z.enum(HOOK_TYPES), text: str(400) }),
  escalation: str(1200),
  cliffhanger: z.object({ type: z.enum(CLIFFHANGER_TYPES), text: str(400), open_question: str(300) }),
  characters: z.array(z.string()).default([]),
  location: str(200),
  tension: z.number().int().min(1).max(10),
  arc_role: z.enum(ARC_ROLES),
  twist_ids: z.array(z.string()).default([]),
});
export type Beat = z.infer<typeof beatSchema>;

export const beatScoreSchema = z.object({
  number: z.number().int().min(1),
  hook_score: z.number().min(0).max(10),
  cliffhanger_score: z.number().min(0).max(10),
  novelty_score: z.number().min(0).max(10),
  issues: z.array(z.string()).default([]),
  fix_suggestion: z.string().default(""),
});
export type BeatScore = z.infer<typeof beatScoreSchema>;
export const beatScoresSchema = z.array(beatScoreSchema);

/** Stored in episodes.scores. `stale` is set when the beat changes after scoring. */
export type StoredScore = BeatScore & { scored_at: string; stale?: boolean };

export const allocationSchema = z.object({
  episodes: z
    .array(
      z.object({
        number: z.number().int().min(1),
        act: z.number().int().min(1).max(4),
        arc_role: z.enum(ARC_ROLES),
        focus: str(400),
      }),
    )
    .min(1),
});
export type Allocation = z.infer<typeof allocationSchema>;

export const generatedBatchSchema = z.object({
  beats: z.array(beatSchema).min(1),
  batch_summary: str(3000),
});

export const generateBeatsInput = z.object({ episode_count: z.number().int().min(1).max(120).optional() });
export const fixBeatInput = z.object({ instruction: z.string().trim().max(1000).optional() });
export const patchBeatInput = z.object({
  beat: beatSchema.omit({ number: true }),
  title: z.string().trim().max(120).optional(),
  /** Set when the user accepted an AI-proposed fix (analytics only). */
  from_fix: z.boolean().optional(),
});
export const reorderInput = z.object({ order: z.array(z.uuid()).min(1) });
export const assignInput = z.object({ episode_ids: z.array(z.uuid()).min(1), assignee_id: z.uuid().nullable() });
export const paywallInput = z.object({ paywall_episode: z.number().int().min(8).max(12) });

export function scoreColor(score: number | undefined | null): "red" | "amber" | "green" | "none" {
  if (score === undefined || score === null) return "none";
  if (score < 5) return "red";
  if (score < 7) return "amber";
  return "green";
}
