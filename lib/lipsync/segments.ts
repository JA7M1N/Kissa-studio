/** Lip-sync segment helpers (client-safe, pure): validation, cost estimate, close-up suggestions. */
import { z } from "zod";

export const LIPSYNC_MODELS = ["lipsync-2-pro", "sync-3", "lipsync-2"] as const;
export type LipsyncModel = (typeof LIPSYNC_MODELS)[number];
export const MIN_SEGMENT_MS = 1000;
export const MAX_SEGMENT_MS = 30_000;

export const segmentSchema = z.object({
  start_ms: z.number().int().min(0),
  end_ms: z.number().int().min(1),
});
export type Segment = z.infer<typeof segmentSchema>;

export const lipsyncStartInput = z.object({
  model: z.enum(LIPSYNC_MODELS).default("lipsync-2-pro"),
  segments: z.array(segmentSchema).min(1).max(20),
  /** The exporter confirmed the AI-generated content declaration (required to submit). */
  declaration: z.boolean().optional(),
});

/** Sorted, non-overlapping, 1–30 s each, inside the video. Returns a problem or null. */
export function validateSegments(segments: Segment[], durationMs: number): string | null {
  const s = [...segments].sort((a, b) => a.start_ms - b.start_ms);
  for (const [i, x] of s.entries()) {
    if (x.end_ms <= x.start_ms) return `Segment ${i + 1} ends before it starts`;
    if (x.end_ms - x.start_ms < MIN_SEGMENT_MS) return `Segment ${i + 1} is shorter than 1 second`;
    if (x.end_ms - x.start_ms > MAX_SEGMENT_MS) return `Segment ${i + 1} is longer than 30 seconds`;
    if (x.end_ms > durationMs + 1) return `Segment ${i + 1} runs past the end of the video`;
    if (i && x.start_ms < s[i - 1].end_ms) return `Segments ${i} and ${i + 1} overlap`;
  }
  return null;
}

export interface LipsyncPricing {
  fps_assumed: number;
  customer_per_second_paise: number;
  models: { model: string; per_frame_usd: number }[];
}

/** Vendor cost (output frames × per-frame rate) and customer price, in paise. */
export function estimateLipsync(
  segments: Segment[],
  model: string,
  fps: number,
  pricing: LipsyncPricing,
  usdInr: number,
) {
  const ms = segments.reduce((a, s) => a + (s.end_ms - s.start_ms), 0);
  const frames = segments.reduce(
    (a, s) => a + Math.ceil(((s.end_ms - s.start_ms) / 1000) * (fps || pricing.fps_assumed)),
    0,
  );
  const row = pricing.models.find((m) => m.model === model);
  return {
    seconds: Math.round(ms / 100) / 10,
    frames,
    vendor_paise: row ? Math.ceil(frames * row.per_frame_usd * usdInr * 100) : 0,
    customer_paise: Math.ceil((ms / 1000) * pricing.customer_per_second_paise),
  };
}

/**
 * Close-ups from the shot list (CU/MCU/ECU framing) mapped to dub timings: a shot covers
 * its dialogue blocks' start..end. Adjacent close-ups merge; results respect segment limits.
 */
export function suggestCloseUps(
  shots: { framing: string; block_ids: string[] }[],
  timings: { block_id: string; start_ms: number; end_ms: number }[],
  durationMs: number,
): Segment[] {
  const at = new Map(timings.map((t) => [t.block_id, t]));
  const raw: Segment[] = [];
  for (const sh of shots) {
    if (!/^(E?CU|MCU)$/i.test(sh.framing.trim())) continue;
    const ts = sh.block_ids.map((b) => at.get(b)).filter((t): t is NonNullable<typeof t> => !!t);
    if (!ts.length) continue;
    raw.push({
      start_ms: Math.max(0, Math.min(...ts.map((t) => t.start_ms)) - 100),
      end_ms: Math.min(durationMs, Math.max(...ts.map((t) => t.end_ms)) + 100),
    });
  }
  raw.sort((a, b) => a.start_ms - b.start_ms);
  const merged: Segment[] = [];
  for (const r of raw) {
    const last = merged.at(-1);
    if (last && r.start_ms <= last.end_ms + 200 && r.end_ms - last.start_ms <= MAX_SEGMENT_MS)
      last.end_ms = Math.max(last.end_ms, r.end_ms);
    else merged.push({ start_ms: Math.max(r.start_ms, last?.end_ms ?? 0), end_ms: r.end_ms });
  }
  return merged
    .map((m) =>
      m.end_ms - m.start_ms < MIN_SEGMENT_MS
        ? { start_ms: m.start_ms, end_ms: Math.min(durationMs, m.start_ms + MIN_SEGMENT_MS) }
        : m,
    )
    .filter(
      (m, i, arr) =>
        m.end_ms - m.start_ms >= MIN_SEGMENT_MS && (i === 0 || m.start_ms >= arr[i - 1].end_ms),
    );
}

export type SegmentStatus = "pending" | "submitted" | "completed" | "failed" | "rejected";
export interface SegmentState extends Segment {
  index: number;
  status: SegmentStatus;
  provider_job_id?: string | null;
  cut_key?: string;
  result_key?: string | null;
  output_url?: string | null;
  error?: string | null;
  frames?: number;
  cost_paise?: number;
}
export const TERMINAL: SegmentStatus[] = ["completed", "failed", "rejected"];
