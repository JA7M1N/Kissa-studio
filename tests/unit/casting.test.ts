/** Auto-casting ranking (pure). */
import { describe, expect, it } from "vitest";
import { castSeries, scoreVoice, suggestVoices, type CastVoice } from "@/lib/loc/casting";
import type { VoiceProfile } from "@/lib/schemas/voice";

const heroine: VoiceProfile = { age_band: "young_adult", gender: "female", energy: 4, pitch: 4, timbre: "bright", warmth: 3, pace: 3, region: "north" };
const hero: VoiceProfile = { age_band: "young_adult", gender: "male", energy: 3, pitch: 2, timbre: "deep", warmth: 3, pace: 3, region: "north" };
const dadi: VoiceProfile = { age_band: "senior", gender: "female", energy: 2, pitch: 3, timbre: "warm", warmth: 5, pace: 2, region: "north" };

const v = (id: string, attributes: CastVoice["attributes"]): CastVoice => ({ id, display_name: id, attributes });
const pool: CastVoice[] = [
  v("priya", { gender: "female", age_band: "young_adult", energy: 4, pitch: 4, timbre: "bright", warmth: 3, pace: 3, region: "north" }),
  v("neha", { gender: "female", age_band: "young_adult", energy: 3, pitch: 4, timbre: "bright", warmth: 4, pace: 3 }),
  v("roopa", { gender: "female", age_band: "senior", energy: 2, pitch: 3, timbre: "warm", warmth: 5, pace: 2, region: "north" }),
  v("rahul", { gender: "male", age_band: "young_adult", energy: 3, pitch: 2, timbre: "deep", warmth: 3, pace: 3, region: "north" }),
  v("amit", { gender: "male", age_band: "adult", energy: 3, pitch: 2, timbre: "husky", warmth: 2, pace: 3, region: "west" }),
  v("untagged", {}),
];

describe("scoreVoice", () => {
  it("gives a perfect match 1 and rules out the other gender", () => {
    expect(scoreVoice(heroine, pool[0].attributes)).toBe(1);
    expect(scoreVoice(heroine, pool[3].attributes)).toBe(-1);
  });
  it("ranks tagged near-matches above untagged voices", () => {
    expect(scoreVoice(heroine, pool[1].attributes)).toBeGreaterThan(scoreVoice(heroine, {}));
    expect(scoreVoice(heroine, {})).toBeGreaterThan(0);
  });
  it("gives half credit for an adjacent age band", () => {
    const a = scoreVoice(hero, { ...pool[3].attributes, age_band: "adult" });
    const b = scoreVoice(hero, { ...pool[3].attributes, age_band: "senior" });
    expect(a).toBeGreaterThan(b);
  });
});

describe("suggestVoices", () => {
  it("returns the top 3 in order, deterministically", () => {
    const s = suggestVoices(dadi, pool);
    expect(s).toHaveLength(3);
    expect(s[0].id).toBe("roopa");
    expect(s.map((x) => x.id)).not.toContain("rahul");
    expect(suggestVoices(dadi, [...pool].reverse()).map((x) => x.id)).toEqual(s.map((x) => x.id));
  });
  it("skips excluded voices", () => {
    expect(suggestVoices(heroine, pool, 3, new Set(["priya"]))[0].id).toBe("neha");
  });
});

describe("castSeries", () => {
  it("never gives two main characters the same voice", () => {
    const twin = { ...heroine };
    const plan = castSeries(
      [
        { id: "meera", profile: heroine, main: true },
        { id: "kavya", profile: twin, main: true },
        { id: "arjun", profile: hero, main: true },
      ],
      pool,
    );
    expect(plan.get("meera")!.pick).toBe("priya");
    expect(plan.get("kavya")!.pick).toBe("neha");
    expect(plan.get("kavya")!.suggestions.map((s) => s.id)).not.toContain("priya");
    expect(plan.get("arjun")!.pick).toBe("rahul");
  });
  it("reserves voices already chosen for main characters, minor characters may share", () => {
    const plan = castSeries(
      [
        { id: "meera", profile: heroine, main: true, current: "neha" },
        { id: "kavya", profile: heroine, main: true },
        { id: "extra", profile: heroine, main: false },
      ],
      pool,
    );
    expect(plan.get("kavya")!.pick).toBe("priya");
    expect(plan.get("extra")!.pick).toBe("priya");
  });
});
