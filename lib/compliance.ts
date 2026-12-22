/**
 * Compliance helpers shared by client and server (pure). Product behaviour for the India IT
 * Amendment Rules 2026 (notified 10 Feb 2026, in force 20 Feb 2026), not legal advice.
 * TODO(legal): have counsel review label wording, metadata fields and the takedown flow.
 */
import { z } from "zod";

export const DECLARATION_TEXT =
  "This file contains synthetically generated audio/visuals and will be labelled as such when published.";

/** Exports that create AI media must carry `declaration: true` (the exporter ticked the box). */
export const declarationField = z.literal(true, { error: "Confirm the AI-generated content declaration" });

export interface UserDeclaration {
  user_id: string;
  text: string;
  at: string;
}

export function makeDeclaration(userId: string, now = new Date()): UserDeclaration {
  return { user_id: userId, text: DECLARATION_TEXT, at: now.toISOString() };
}

export type AiComponent = "dub" | "lipsync" | "tts";
export const LABEL_POSITIONS = ["top-left", "top-right", "bottom-left", "bottom-right"] as const;

export interface LabelSpec {
  text: string;
  position: (typeof LABEL_POSITIONS)[number];
  /** 0..1 */
  opacity: number;
  /** Show for the first N seconds; null = whole duration. */
  duration_s: number | null;
  /** Font size as a share of video height. */
  size_pct: number;
  /** Speak a short disclosure at the start (if the platform requires it). */
  audio_disclosure: boolean;
}

export const DEFAULT_LABEL_TEXT: Record<"dub" | "lipsync", string> = {
  dub: "AI-generated voice | AI आवाज़",
  lipsync: "AI-generated voice and visuals | AI आवाज़ और दृश्य",
};

const labelSpecSchema = z
  .object({
    text: z.string().min(1).max(120).optional(),
    position: z.enum(LABEL_POSITIONS).optional(),
    opacity: z.number().min(0.3).max(1).optional(),
    duration_s: z.number().int().min(3).max(600).nullable().optional(),
    size_pct: z.number().min(2).max(8).optional(),
    audio_disclosure: z.boolean().optional(),
  })
  .partial();

/** Platform profile delivery_spec.label (a string or an object) merged over the defaults. */
export function resolveLabel(deliverySpec: unknown, components: AiComponent[]): LabelSpec {
  const raw = (deliverySpec as { label?: unknown } | null)?.label;
  const parsed = labelSpecSchema.safeParse(typeof raw === "string" ? { text: raw } : (raw ?? {}));
  const o = parsed.success ? parsed.data : {};
  return {
    text: (o.text ?? (components.includes("lipsync") ? DEFAULT_LABEL_TEXT.lipsync : DEFAULT_LABEL_TEXT.dub)).normalize("NFC"),
    position: o.position ?? "top-left",
    opacity: o.opacity ?? 0.85,
    duration_s: o.duration_s ?? null,
    size_pct: o.size_pct ?? 3.2,
    audio_disclosure: o.audio_disclosure ?? false,
  };
}

// ---------------------------------------------------------------------------
// Takedowns
// ---------------------------------------------------------------------------

export const TAKEDOWN_REASONS = ["non_consensual_deepfake", "impersonation", "copyright", "other"] as const;
export const TAKEDOWN_REASON_LABELS: Record<(typeof TAKEDOWN_REASONS)[number], string> = {
  non_consensual_deepfake: "Non-consensual deepfake",
  impersonation: "Impersonation",
  copyright: "Copyright",
  other: "Other",
};
export const TAKEDOWN_SLA_MS = 2 * 60 * 60 * 1000;
export const ESCALATE_WITHIN_MS = 30 * 60 * 1000;
export const TAKEDOWN_DECLARATION =
  "I believe in good faith that this content is unlawful or used without consent, and the information I gave is accurate.";

export const takedownInput = z
  .object({
    asset_ref: z.string().trim().max(2000).optional(),
    description: z.string().trim().max(5000).optional(),
    reason: z.enum(TAKEDOWN_REASONS),
    name: z.string().trim().min(2).max(200),
    email: z.email().max(320),
    evidence_url: z.url().max(2000).optional().or(z.literal("").transform(() => undefined)),
    declaration: z.literal(true, { error: "Please confirm the declaration" }),
    /** honeypot: bots fill every field */
    website: z.string().max(0).optional(),
  })
  .refine((v) => (v.asset_ref?.length ?? 0) > 0 || (v.description?.length ?? 0) > 9, { message: "Give a link to the content or describe it", path: ["asset_ref"] });

export function slaDueAt(receivedAt: Date): Date {
  return new Date(receivedAt.getTime() + TAKEDOWN_SLA_MS);
}

/** Minutes left (negative when overdue) and whether an open request needs an escalation alert. */
export function slaState(due: Date, now = new Date()) {
  const left = due.getTime() - now.getTime();
  return { minutes_left: Math.floor(left / 60_000), overdue: left < 0, escalate: left <= ESCALATE_WITHIN_MS };
}

/** Pull a media asset id out of a pasted Kissa link (…/assets/<uuid>/…), if there is one. */
export function assetIdFromRef(ref: string | undefined): string | null {
  const m = ref?.match(/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return m ? m[1].toLowerCase() : null;
}
