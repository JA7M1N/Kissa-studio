/** Export options and shot-list schema (client-safe). */
import { z } from "zod";

export const FRAMINGS = ["CU", "MCU", "MS", "WS", "OTS", "INSERT"] as const;
const shortList = z.array(z.string().trim().min(1).max(120)).max(20).default([]);

export const shotSchema = z.object({
  shot_no: z.number().int().min(1),
  block_ids: z.array(z.string().min(1).max(40)).min(1),
  framing: z.enum(FRAMINGS),
  vertical_note: z.string().trim().max(300).default(""),
  characters: shortList,
  location: z.string().trim().max(200).default(""),
  props: shortList,
  wardrobe: shortList,
  est_seconds: z.number().min(0).max(120),
});
export type Shot = z.infer<typeof shotSchema>;
export const shotListSchema = z.object({ shots: z.array(shotSchema).min(1).max(200) });

export const EXPORT_KINDS = ["pdf", "fountain", "xlsx", "json", "package"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export const DEFAULT_AI_DISCLOSURE = "AI-assisted drafting disclosed: portions of this script were drafted with AI tools and reviewed by the credited writers.";

export const exportOptionsSchema = z.object({
  approved_only: z.boolean().default(true),
  from: z.number().int().min(1).max(500).optional(),
  to: z.number().int().min(1).max(500).optional(),
  include_beats: z.boolean().default(false),
  shot_list: z.boolean().default(false),
  credited_writers: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  ai_disclosure: z.string().trim().max(400).default(DEFAULT_AI_DISCLOSURE),
  watermark: z.string().trim().max(80).optional(),
});
export type ExportOptions = z.infer<typeof exportOptionsSchema>;

export const exportInput = z.object({ kind: z.enum(EXPORT_KINDS), options: exportOptionsSchema.default(exportOptionsSchema.parse({})) });
