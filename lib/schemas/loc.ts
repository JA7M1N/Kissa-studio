/** Localization inputs (client-safe). */
import { z } from "zod";
import { LOCALIZATION_TARGETS } from "../languages";

export const startLocalizationInput = z.object({ target_language: z.enum(LOCALIZATION_TARGETS as [string, ...string[]]) });

export const updateLineInput = z.object({
  action: z.enum(["edit", "approve", "unapprove", "note"]),
  target_text: z.string().max(2000).optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

export const episodeRef = z.object({ episode_id: z.uuid() });

export const srtOptionsInput = z.object({
  roman: z.boolean().default(false),
  bom: z.boolean().default(false),
  crlf: z.boolean().default(false),
  speaker_prefix: z.boolean().default(false),
});
export type SrtExportOptions = z.infer<typeof srtOptionsInput>;

export const srtCheckInput = z.object({ episode_id: z.uuid(), options: srtOptionsInput.default(srtOptionsInput.parse({})) });
export const srtExportInput = z.object({ episode_ids: z.array(z.uuid()).max(200).optional(), options: srtOptionsInput.default(srtOptionsInput.parse({})) });

export const llmTranslationSchema = z.object({ lines: z.array(z.object({ block_id: z.string().min(1).max(40), text: z.string().max(2000) })) });
