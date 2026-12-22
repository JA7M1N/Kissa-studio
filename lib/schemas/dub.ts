/** Dubbing inputs (client-safe). */
import { z } from "zod";

export const SOURCE_ROLES = ["source_video", "mne", "original_mix", "source_timing"] as const;
export type SourceRole = (typeof SOURCE_ROLES)[number];
export const ROLE_KIND = { source_video: "video", mne: "mne", original_mix: "mix", source_timing: "srt" } as const;
export const ROLE_MIME: Record<SourceRole, RegExp> = {
  source_video: /^video\/(mp4|quicktime|webm|x-matroska)$/,
  mne: /^audio\//,
  original_mix: /^audio\//,
  source_timing: /^(application\/x-subrip|text\/plain|text\/srt|application\/octet-stream)$/,
};
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;

export const uploadInput = z.object({
  role: z.enum(SOURCE_ROLES),
  mime: z.string().min(3).max(100),
  bytes: z.number().int().positive().max(MAX_UPLOAD_BYTES),
  filename: z.string().min(1).max(200),
});

export const dubStartInput = z.object({
  episode_ids: z.array(z.uuid()).max(200).optional(),
  /** Per-line take numbers to force a fresh synthesis (QA "Regenerate"). */
  takes: z.record(z.string().max(40), z.number().int().min(0).max(50)).optional(),
  gap_ms: z.number().int().min(0).max(2000).optional(),
  slack_ms: z.number().int().min(0).max(1000).optional(),
  /** The exporter confirmed the AI-generated content declaration (required). */
  declaration: z.boolean().optional(),
});

export interface DubLineLog {
  block_id: string;
  character: string;
  voice_id: string;
  text: string;
  start_ms: number;
  end_ms: number;
  tts_ms: number;
  slot_ms: number | null;
  ratio: number;
  tempo: number;
  rephrases: number;
  cached: boolean;
  flags: string[];
}
