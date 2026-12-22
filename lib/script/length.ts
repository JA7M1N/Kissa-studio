/** Length guard (client-safe, pure). */
import { graphemeCount } from "../text";
import type { Block } from "../schemas/script";

export const ACTION_BLOCK_MS = 2000;
export const ONSCREEN_BLOCK_MS = 1500;
export const LENGTH_TOLERANCE = 0.15;

export function dialogueMs(text: string, cps: number): number {
  return Math.round((graphemeCount(text) / cps) * 1000);
}

/** Fill est_ms on dialogue blocks and return the total (2 s per action block). */
export function estimate(blocks: Block[], cps: number): { blocks: Block[]; total: number } {
  let total = 0;
  const out = blocks.map((b) => {
    if (b.type === "dialogue") {
      const est_ms = dialogueMs(b.text, cps);
      total += est_ms;
      return { ...b, est_ms };
    }
    if (b.type === "action") total += ACTION_BLOCK_MS;
    if (b.type === "onscreen_text") total += ONSCREEN_BLOCK_MS;
    return b;
  });
  return { blocks: out, total };
}

export type LengthVerdict = "ok" | "too_short" | "too_long";

/** Outside the target range by more than the tolerance? */
export function lengthVerdict(totalMs: number, minMs: number, maxMs: number, tolerance = LENGTH_TOLERANCE): LengthVerdict {
  if (totalMs < minMs * (1 - tolerance)) return "too_short";
  if (totalMs > maxMs * (1 + tolerance)) return "too_long";
  return "ok";
}
