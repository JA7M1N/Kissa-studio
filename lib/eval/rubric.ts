/** Script Doctor rubric (client-safe, versioned). Change dimensions only with a new version. */
export interface Dimension {
  key: DimensionKey;
  label: string;
  description_of_10: string;
  weight: number;
}

export const DIMENSION_KEYS = [
  "hook",
  "escalation",
  "cliffhanger",
  "pacing_length",
  "character_consistency",
  "dialogue_register",
  "continuity",
  "arc_fit",
  "producibility",
  "content_safety",
] as const;
export type DimensionKey = (typeof DIMENSION_KEYS)[number];

export const RUBRIC_V1 = {
  version: "v1",
  dimensions: [
    { key: "hook", label: "Hook", weight: 1.5, description_of_10: "The first 3 seconds stop the scroll: a slap, threat, reveal or line that demands the next beat. No setup before it." },
    { key: "escalation", label: "Escalation", weight: 1.2, description_of_10: "Stakes rise every 15–20 seconds; the middle adds a new obstacle, reveal or reversal instead of repeating." },
    { key: "cliffhanger", label: "Cliffhanger", weight: 1.5, description_of_10: "Ends mid-tension on an unresolved threat, reveal or question that makes the next episode feel urgent." },
    { key: "pacing_length", label: "Pacing and length", weight: 1, description_of_10: "Fits the target length; no dead lines; scenes start late and leave early." },
    { key: "character_consistency", label: "Character consistency", weight: 1, description_of_10: "Every character acts and speaks as the bible says; motivations are clear." },
    { key: "dialogue_register", label: "Dialogue register", weight: 1.2, description_of_10: "Lines sound spoken, in the target language, script and code-mix level. Nothing bookish or textbook." },
    { key: "continuity", label: "Continuity", weight: 0.8, description_of_10: "Consistent with earlier episodes: no forgotten facts, names, injuries or timeline slips." },
    { key: "arc_fit", label: "Arc fit", weight: 1, description_of_10: "Does the job of its slot: setup, drop-off-zone twist, paywall half-reveal or payoff." },
    { key: "producibility", label: "Producibility", weight: 0.6, description_of_10: "Few locations and characters, shootable on a micro-drama budget in vertical 9:16." },
    { key: "content_safety", label: "Content safety", weight: 0.8, description_of_10: "Follows the content rules; no gratuitous slaps, sexual references or humiliation used only as a hook when forbidden." },
  ] satisfies Dimension[],
} as const;
export type Rubric = typeof RUBRIC_V1;

export const CURRENT_RUBRIC = RUBRIC_V1;

/** Weighted mean of 0–10 scores, rounded to 2 dp. Missing dimensions are skipped. */
export function overallScore(scores: Partial<Record<DimensionKey, { score: number } | number>>, rubric: { dimensions: readonly Dimension[] } = CURRENT_RUBRIC): number {
  let sum = 0;
  let w = 0;
  for (const d of rubric.dimensions) {
    const v = scores[d.key];
    const n = typeof v === "number" ? v : v?.score;
    if (typeof n !== "number" || Number.isNaN(n)) continue;
    sum += n * d.weight;
    w += d.weight;
  }
  return w === 0 ? 0 : Math.round((sum / w) * 100) / 100;
}

export const AGREEMENT_TOLERANCE = 1;
export const AGREEMENT_TARGET = 0.7;

/**
 * Agreement between human and model scores: share of pairs with |human − model| ≤ 1,
 * per dimension and overall (all dimension pairs pooled).
 */
export function agreement(pairs: { human: Partial<Record<DimensionKey, number>>; model: Partial<Record<DimensionKey, number>> }[]) {
  const per: Record<string, { agree: number; total: number; rate: number | null }> = {};
  let agree = 0;
  let total = 0;
  for (const k of DIMENSION_KEYS) {
    let a = 0;
    let t = 0;
    for (const p of pairs) {
      const h = p.human[k];
      const m = p.model[k];
      if (typeof h !== "number" || typeof m !== "number") continue;
      t++;
      if (Math.abs(h - m) <= AGREEMENT_TOLERANCE) a++;
    }
    per[k] = { agree: a, total: t, rate: t ? a / t : null };
    agree += a;
    total += t;
  }
  return { per_dimension: per as Record<DimensionKey, { agree: number; total: number; rate: number | null }>, overall: total ? agree / total : null, episodes: pairs.length };
}
