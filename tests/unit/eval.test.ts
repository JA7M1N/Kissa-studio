import { describe, expect, it } from "vitest";
import { agreement, CURRENT_RUBRIC, DIMENSION_KEYS, overallScore } from "@/lib/eval/rubric";
import { episodeEvalSchema, hookcheckSchema, seriesEvalSchema } from "@/lib/schemas/eval";
import { detectScript } from "@/lib/text";
import weak from "../fixtures/eval/weak-result.json";

describe("rubric", () => {
  it("has 10 weighted dimensions", () => {
    expect(CURRENT_RUBRIC.dimensions.map((d) => d.key)).toEqual([...DIMENSION_KEYS]);
    expect(CURRENT_RUBRIC.dimensions.every((d) => d.weight > 0 && d.description_of_10.length > 20)).toBe(true);
  });

  it("overall is the weighted mean", () => {
    const all7 = Object.fromEntries(DIMENSION_KEYS.map((k) => [k, 7]));
    expect(overallScore(all7)).toBe(7);
    const mixed = { ...all7, hook: 10, producibility: 0 };
    // hook weight 1.5 adds +4.5, producibility weight 0.6 removes 4.2, total weight 10.6
    expect(overallScore(mixed)).toBeCloseTo(7 + (4.5 - 4.2) / 10.6, 2);
    expect(overallScore({})).toBe(0);
  });
});

describe("schemas", () => {
  it("parses a weak-episode evaluation with all 10 dimensions", () => {
    const e = episodeEvalSchema.parse(weak);
    expect(Object.keys(e.scores)).toHaveLength(10);
    expect(e.scores.hook.score).toBeLessThanOrEqual(4);
    expect(e.scores.cliffhanger.score).toBeLessThanOrEqual(4);
    const bookish = e.line_comments.find((c) => c.block_id === "b3")!;
    expect(detectScript(bookish.suggested_text!)).toBe("Deva");
  });

  it("rejects an evaluation missing a dimension or with out-of-range scores", () => {
    const { hook: _h, ...rest } = weak.scores;
    void _h;
    expect(episodeEvalSchema.safeParse({ ...weak, scores: rest }).success).toBe(false);
    expect(episodeEvalSchema.safeParse({ ...weak, scores: { ...weak.scores, hook: { score: 11, reason: "x" } } }).success).toBe(false);
  });

  it("parses series and hookcheck outputs", () => {
    expect(seriesEvalSchema.safeParse({ retention_risks: [{ episode_range: "4-6", reason: "Repeats ep 3" }], pacing_notes: "a", paywall_assessment: "b", character_arc_notes: "c", genre_fit_notes: "d", overall: "e" }).success).toBe(true);
    expect(hookcheckSchema.safeParse({ hook: { score: 3, reason: "slow" }, cliffhanger: { score: 8, reason: "good" }, top_3_fixes: ["x", "y", "z"] }).success).toBe(true);
  });
});

describe("calibration agreement", () => {
  it("counts |human − model| ≤ 1 per dimension and overall", () => {
    const model = Object.fromEntries(DIMENSION_KEYS.map((k) => [k, 6]));
    const pairs = [
      { human: { ...model, hook: 7, cliffhanger: 9 }, model }, // hook agrees (Δ1), cliffhanger doesn't (Δ3)
      { human: { ...model, hook: 3 }, model }, // hook disagrees
    ];
    const r = agreement(pairs);
    expect(r.episodes).toBe(2);
    expect(r.per_dimension.hook).toEqual({ agree: 1, total: 2, rate: 0.5 });
    expect(r.per_dimension.cliffhanger.rate).toBe(0.5);
    expect(r.per_dimension.continuity.rate).toBe(1);
    expect(r.overall).toBeCloseTo(18 / 20);
  });

  it("returns null rates with no pairs", () => {
    const r = agreement([]);
    expect(r.overall).toBeNull();
    expect(r.per_dimension.hook.rate).toBeNull();
  });
});
