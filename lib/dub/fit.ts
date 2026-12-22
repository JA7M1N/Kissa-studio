/**
 * Dubbing timing decisions (pure, server and worker). A line longer than its slot is sped up
 * (pitch-preserving atempo) by at most 1.15x; beyond that it is rephrased shorter (max two
 * tries) and then sped up to the cap and flagged 'overflow'.
 */
import { createHash } from "node:crypto";
import type { Cue } from "../loc/srt";

export const MAX_TEMPO = 1.15;
export const DEFAULT_SLACK_MS = 200;
export const DEFAULT_GAP_MS = 250;
export const MAX_REPHRASES = 2;

export type FitDecision = { action: "fits"; ratio: number } | { action: "stretch"; ratio: number } | { action: "rephrase"; ratio: number };

export function fitDecision(ttsMs: number, slotMs: number): FitDecision {
  const ratio = slotMs > 0 ? ttsMs / slotMs : Infinity;
  if (ratio <= 1) return { action: "fits", ratio };
  if (ratio <= MAX_TEMPO) return { action: "stretch", ratio };
  return { action: "rephrase", ratio };
}

export const LINE_DUB_FLAGS = ["overflow", "sped_up", "rephrased", "no_slot"] as const;
export type LineDubFlag = (typeof LINE_DUB_FLAGS)[number];

export interface Slot {
  start_ms: number;
  /** Maximum time the line may take. */
  slot_ms: number;
}

/**
 * Video mode: the i-th cue of the original dialogue SRT is the i-th dialogue line. The slot
 * is the cue's duration plus slack, but never runs into the next cue.
 */
export function slotsFromCues(cues: Cue[], lineCount: number, slackMs = DEFAULT_SLACK_MS): (Slot | null)[] {
  return Array.from({ length: lineCount }, (_, i) => {
    const c = cues[i];
    if (!c) return null;
    const next = cues[i + 1]?.start_ms ?? Infinity;
    return { start_ms: c.start_ms, slot_ms: Math.max(1, Math.min(c.end_ms + slackMs, next) - c.start_ms) };
  });
}

/** Script-first mode: lines one after another with a gap; returns start times. */
export function sequentialStarts(durations: number[], gapMs = DEFAULT_GAP_MS, leadInMs = 0): number[] {
  const out: number[] = [];
  let t = leadInMs;
  for (const d of durations) {
    out.push(t);
    t += d + gapMs;
  }
  return out;
}

/** Bracketed action tags ([whispers]) aren't supported by our TTS models: strip them. */
export function stripTags(text: string): string {
  return text.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
}

/** TTS cache key: the same text, voice, settings and take never calls the vendor twice. */
export function ttsCacheKey(p: { provider: string; voice: string; language: string; text: string; pace?: number; take?: number }): string {
  return createHash("sha256")
    .update(JSON.stringify([p.provider, p.voice, p.language, p.text.normalize("NFC"), p.pace ?? 1, p.take ?? 0]))
    .digest("hex");
}

/** Rolling speech rate (graphemes per second) for settings.speech_rates. */
export function rollingRate(previous: number | undefined, measured: number, weight = 0.2): number {
  if (!Number.isFinite(measured) || measured <= 0) return previous ?? 0;
  return Math.round((previous ? previous * (1 - weight) + measured * weight : measured) * 100) / 100;
}
