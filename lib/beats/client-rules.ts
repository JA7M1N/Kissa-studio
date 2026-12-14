/** Re-run the deterministic rules in the browser (e.g. when the paywall episode changes). */
import { runBeatRules, type RuleIssue } from "./rules";
import type { Beat, BeatScore } from "../schemas/beats";

export function rulesForClient(
  eps: { number: number; beat: Beat | null; score: (BeatScore & { stale?: boolean }) | null }[],
  paywall: number,
  characters: { id: string; name: string }[],
  twistIds?: string[],
): RuleIssue[] {
  const beats = eps.filter((e) => e.beat).map((e) => e.beat!);
  const scores = new Map(eps.filter((e) => e.score && !e.score.stale).map((e) => [e.number, e.score!]));
  return runBeatRules({ beats, scores, paywallEpisode: paywall, characters, twistIds });
}
