/**
 * Deterministic beat checks (no LLM). Shown next to the model's scores so writers can trust
 * the structural rules even when a model scores generously.
 */
import type { Beat, BeatScore } from "../schemas/beats";

export type RuleKey =
  | "repeated_cliffhanger_types"
  | "dropoff_zone_novelty"
  | "paywall_strongest"
  | "character_absence"
  | "twists_without_setup";

export interface RuleIssue {
  rule: RuleKey;
  severity: "high" | "medium" | "low";
  episodes: number[];
  message: string;
}

type ScoreMap = Map<number, Pick<BeatScore, "cliffhanger_score" | "novelty_score" | "hook_score">>;

const byNumber = (beats: Beat[]) => [...beats].sort((a, b) => a.number - b.number);

export const DROPOFF_ZONE = [4, 5, 6, 7] as const;
const NEW_THREAT_TYPES = new Set(["threat", "twist", "reveal", "arrival"]);

/** Three or more consecutive episodes ending on the same cliffhanger type. */
export function repeatedCliffhangerTypes(beats: Beat[], runLength = 3): RuleIssue[] {
  const sorted = byNumber(beats);
  const out: RuleIssue[] = [];
  let start = 0;
  for (let i = 1; i <= sorted.length; i++) {
    const same = i < sorted.length && sorted[i].cliffhanger.type === sorted[start].cliffhanger.type;
    if (!same) {
      const run = sorted.slice(start, i);
      if (run.length >= runLength) {
        out.push({
          rule: "repeated_cliffhanger_types",
          severity: "medium",
          episodes: run.map((b) => b.number),
          message: `Episodes ${run[0].number}–${run.at(-1)!.number} all end on a "${run[0].cliffhanger.type}" cliffhanger. Vary the ending type.`,
        });
      }
      start = i;
    }
  }
  return out;
}

/** Eps 4–7 each need a twist or a new threat, and novelty >= 7 when scored. */
export function dropoffZoneNovelty(beats: Beat[], scores: ScoreMap = new Map()): RuleIssue[] {
  const out: RuleIssue[] = [];
  for (const b of byNumber(beats).filter((x) => (DROPOFF_ZONE as readonly number[]).includes(x.number))) {
    const fresh = b.twist_ids.length > 0 || NEW_THREAT_TYPES.has(b.cliffhanger.type);
    if (!fresh) {
      out.push({
        rule: "dropoff_zone_novelty",
        severity: "high",
        episodes: [b.number],
        message: `Episode ${b.number} is in the drop-off zone (4–7) but has no twist or new threat.`,
      });
    }
    const s = scores.get(b.number);
    if (s && s.novelty_score < 7) {
      out.push({
        rule: "dropoff_zone_novelty",
        severity: "high",
        episodes: [b.number],
        message: `Episode ${b.number} novelty is ${s.novelty_score}; the drop-off zone needs 7 or more.`,
      });
    }
  }
  return out;
}

/**
 * The episode before the paywall must be a half-reveal, and its cliffhanger must be the
 * strongest of episodes 8–12 (and at least 9 once scored).
 */
export function paywallStrongest(beats: Beat[], scores: ScoreMap, paywallEpisode: number): RuleIssue[] {
  const pre = paywallEpisode - 1;
  const out: RuleIssue[] = [];
  const beat = beats.find((b) => b.number === pre);
  if (!beat) {
    return [{ rule: "paywall_strongest", severity: "high", episodes: [pre], message: `There is no episode ${pre} before the paywall.` }];
  }
  if (beat.arc_role !== "paywall_halfreveal") {
    out.push({
      rule: "paywall_strongest",
      severity: "high",
      episodes: [pre],
      message: `Episode ${pre} (just before the paywall) should be the half-reveal, not "${beat.arc_role}".`,
    });
  }
  const preScore = scores.get(pre)?.cliffhanger_score;
  if (preScore !== undefined) {
    if (preScore < 9) {
      out.push({
        rule: "paywall_strongest",
        severity: "high",
        episodes: [pre],
        message: `Episode ${pre}'s cliffhanger scores ${preScore}; the pre-paywall episode needs 9 or more.`,
      });
    }
    const window = beats.filter((b) => b.number >= 8 && b.number <= 12 && b.number !== pre && scores.has(b.number));
    const stronger = window.filter((b) => scores.get(b.number)!.cliffhanger_score > preScore);
    if (stronger.length) {
      out.push({
        rule: "paywall_strongest",
        severity: "medium",
        episodes: [pre, ...stronger.map((b) => b.number)],
        message: `Episode ${stronger.map((b) => b.number).join(", ")} has a stronger cliffhanger than episode ${pre}. Move the strongest one to just before the paywall.`,
      });
    }
  }
  return out;
}

/** Characters who vanish for more than `maxGap` consecutive episodes after they first appear. */
export function characterAbsence(
  beats: Beat[],
  characters: { id: string; name: string }[],
  maxGap = 10,
): RuleIssue[] {
  const sorted = byNumber(beats);
  const out: RuleIssue[] = [];
  for (const c of characters) {
    const seen = sorted.filter((b) => b.characters.includes(c.id)).map((b) => b.number);
    if (seen.length === 0) continue;
    const last = sorted.at(-1)!.number;
    const points = [...seen, last + 1];
    for (let i = 0; i < points.length - 1; i++) {
      const gap = points[i + 1] - points[i] - 1;
      if (gap > maxGap) {
        out.push({
          rule: "character_absence",
          severity: "low",
          episodes: [points[i] + 1, Math.min(points[i + 1] - 1, last)],
          message: `${c.name} is absent from episode ${points[i] + 1} to ${Math.min(points[i + 1] - 1, last)} (${gap} episodes).`,
        });
      }
    }
  }
  return out;
}

/** A twist that appears in only one beat has no on-screen setup before its reveal. */
export function twistsWithoutSetup(beats: Beat[], knownTwistIds?: string[]): RuleIssue[] {
  const where = new Map<string, number[]>();
  for (const b of byNumber(beats)) for (const t of b.twist_ids) where.set(t, [...(where.get(t) ?? []), b.number]);
  const out: RuleIssue[] = [];
  for (const [id, eps] of where) {
    if (knownTwistIds && !knownTwistIds.includes(id)) {
      out.push({ rule: "twists_without_setup", severity: "low", episodes: eps, message: `Twist "${id}" is not in the bible's twist list.` });
    } else if (eps.length === 1) {
      out.push({
        rule: "twists_without_setup",
        severity: "medium",
        episodes: eps,
        message: `Twist ${id} appears only in episode ${eps[0]}. Plant it in an earlier episode so the reveal feels earned.`,
      });
    }
  }
  return out;
}

export function runBeatRules(args: {
  beats: Beat[];
  scores?: ScoreMap;
  paywallEpisode: number;
  characters?: { id: string; name: string }[];
  twistIds?: string[];
}): RuleIssue[] {
  const scores = args.scores ?? new Map();
  return [
    ...repeatedCliffhangerTypes(args.beats),
    ...dropoffZoneNovelty(args.beats, scores),
    ...paywallStrongest(args.beats, scores, args.paywallEpisode),
    ...characterAbsence(args.beats, args.characters ?? []),
    ...twistsWithoutSetup(args.beats, args.twistIds),
  ];
}
