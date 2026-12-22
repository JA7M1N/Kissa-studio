/** Per-line translation flags (client-safe). */
import { scriptCounts } from "../text";
import { LATIN_ALLOWANCE } from "../script/checks";
import { graphemeCount } from "../text";

export const LINE_FLAGS = ["length_over", "glossary_missing", "wrong_script", "empty"] as const;
export type LineFlag = (typeof LINE_FLAGS)[number];
export const DEFAULT_LENGTH_RATIO = 1.25;

export function lineFlags(input: {
  source: string;
  target: string | null;
  targetScript: string;
  glossaryMissing?: boolean;
  lengthRatio?: number;
}): LineFlag[] {
  const flags: LineFlag[] = [];
  const t = (input.target ?? "").trim();
  if (!t) return ["empty"];
  if (graphemeCount(t) > graphemeCount(input.source.trim()) * (input.lengthRatio ?? DEFAULT_LENGTH_RATIO)) flags.push("length_over");
  if (input.glossaryMissing) flags.push("glossary_missing");
  const counts = scriptCounts(t);
  let total = 0;
  let other = 0;
  let latin = 0;
  for (const [sc, n] of Object.entries(counts)) {
    total += n;
    if (sc === input.targetScript) continue;
    if (sc === "Latn") latin += n;
    else other += n;
  }
  const wrong = input.targetScript === "Latn" ? other + 0 : other + Math.max(0, latin - LATIN_ALLOWANCE * total);
  if (total > 0 && wrong / total > 0.2) flags.push("wrong_script");
  return flags;
}
