/** Style memory schemas (client-safe). */
import { z } from "zod";
import { GENRE_KEYS } from "../tropes";

export const STYLE_LANGUAGES = ["hi", "hinglish", "en-IN", "ta", "te", "kn", "bn", "mr", "ml", "gu", "pa", "od"] as const;
export const SCENE_TYPES = ["hook", "confrontation", "romance", "reveal", "cliffhanger", "comedy", "exposition", "other"] as const;
export type SceneType = (typeof SCENE_TYPES)[number];

export const STYLE_EXTENSIONS = { pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", fountain: "text/plain", txt: "text/plain" } as const;
export type StyleExt = keyof typeof STYLE_EXTENSIONS;
export const MAX_STYLE_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_STYLE_FILES = 50;

export function styleExt(filename: string): StyleExt | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  return ext in STYLE_EXTENSIONS ? (ext as StyleExt) : null;
}

export const classifySchema = z.object({
  items: z.array(
    z.object({
      i: z.number().int().min(0),
      language: z.enum(STYLE_LANGUAGES),
      genre: z.enum([...GENRE_KEYS, "other"]),
      scene_type: z.enum(SCENE_TYPES),
    }),
  ),
});

export const STYLE_CONSENT_TEXT =
  "I confirm this workspace owns or is licensed to use these scripts for AI style reference.";

export const styleConsentInput = z.object({
  confirm: z.literal(true, { error: "You must confirm the rights statement" }),
  name: z.string().trim().min(2, "Enter your full name").max(120),
  /** Always true: style samples can never be shared outside the workspace. */
  workspace_only: z.literal(true).default(true),
});

export const styleUploadInput = z.object({
  consent_id: z.uuid(),
  files: z
    .array(
      z.object({
        filename: z.string().trim().min(1).max(200).refine((f) => styleExt(f) !== null, "Use PDF, DOCX, Fountain or TXT"),
        bytes: z.number().int().positive().max(MAX_STYLE_FILE_BYTES, "Files must be 20 MB or smaller"),
      }),
    )
    .min(1)
    .max(MAX_STYLE_FILES, `Upload at most ${MAX_STYLE_FILES} files at a time`),
});

export const styleIngestInput = z.object({ asset_ids: z.array(z.uuid()).min(1).max(MAX_STYLE_FILES) });

export const testRetrievalInput = z.object({
  query: z.string().trim().min(3).max(2000),
  language: z.enum(STYLE_LANGUAGES),
  genre: z.string().optional(),
  scene_types: z.array(z.enum(SCENE_TYPES)).optional(),
  k: z.number().int().min(1).max(10).default(4),
});

export type StyleAssetStatus = "uploading" | "queued" | "ingesting" | "ready" | "failed";
export interface StyleAssetMeta {
  purpose: "style_corpus";
  filename: string;
  consent_record_id: string;
  status: StyleAssetStatus;
  sample_count?: number;
  error?: string;
}
