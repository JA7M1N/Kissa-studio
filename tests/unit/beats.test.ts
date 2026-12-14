import { describe, expect, it } from "vitest";
import batch1 from "../fixtures/beats/batch1.json";
import batch2 from "../fixtures/beats/batch2.json";
import { generatedBatchSchema, beatSchema, scoreColor, type Beat } from "@/lib/schemas/beats";
import {
  characterAbsence,
  dropoffZoneNovelty,
  paywallStrongest,
  repeatedCliffhangerTypes,
  runBeatRules,
  twistsWithoutSetup,
} from "@/lib/beats/rules";
import { beatDiff, retentionData } from "@/lib/beats/chart";
import { normaliseAllocation, normaliseCharacters } from "@/lib/server/beats";
import { createPromptRegistry } from "@/lib/server/llm/promptRegistry";

const base: Beat = beatSchema.parse(batch1.beats[0]);
function beat(n: number, patch: Partial<Beat> = {}): Beat {
  return { ...base, number: n, cliffhanger: { ...base.cliffhanger, type: (["reveal", "threat", "decision"] as const)[n % 3] }, twist_ids: [], characters: [], ...patch };
}
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

describe("beat schemas", () => {
  it("accepts the fixture batches", () => {
    expect(generatedBatchSchema.safeParse(batch1).success).toBe(true);
    expect(generatedBatchSchema.safeParse(batch2).success).toBe(true);
  });
  it("rejects unknown cliffhanger types and tension out of range", () => {
    expect(beatSchema.safeParse({ ...base, cliffhanger: { ...base.cliffhanger, type: "tbc" } }).success).toBe(false);
    expect(beatSchema.safeParse({ ...base, tension: 11 }).success).toBe(false);
  });
  it("colours scores red < 5, amber < 7, green otherwise", () => {
    expect([scoreColor(4.9), scoreColor(5), scoreColor(6.9), scoreColor(7), scoreColor(undefined)]).toEqual(["red", "amber", "amber", "green", "none"]);
  });
});

describe("rules", () => {
  it("catches three identical cliffhanger types in a row", () => {
    const beats = range(1, 8).map((n) => beat(n, n >= 3 && n <= 5 ? { cliffhanger: { ...base.cliffhanger, type: "threat" } } : {}));
    // n=2 is "decision"(2%3=2), 3..5 threat, 6 is reveal → run 3..5
    const issues = repeatedCliffhangerTypes(beats);
    expect(issues).toHaveLength(1);
    expect(issues[0].episodes).toEqual([3, 4, 5]);
    expect(repeatedCliffhangerTypes(range(1, 6).map((n) => beat(n)))).toEqual([]);
  });

  it("flags drop-off episodes without a twist or new threat, and low novelty", () => {
    const beats = range(1, 8).map((n) => beat(n, { cliffhanger: { ...base.cliffhanger, type: n === 5 ? "emotional" : "threat" } }));
    const issues = dropoffZoneNovelty(beats, new Map([[6, { novelty_score: 5, hook_score: 8, cliffhanger_score: 8 }]]));
    expect(issues.map((i) => i.episodes[0]).sort()).toEqual([5, 6]);
  });

  it("requires the strongest cliffhanger of eps 8–12 right before the paywall", () => {
    const beats = range(1, 12).map((n) => beat(n, { arc_role: n === 10 ? "paywall_halfreveal" : "escalation" }));
    const s = (c: number) => ({ cliffhanger_score: c, hook_score: 8, novelty_score: 8 });
    expect(paywallStrongest(beats, new Map([[10, s(9.5)], [9, s(8)]]), 11)).toEqual([]);
    const weak = paywallStrongest(beats, new Map([[10, s(7)], [12, s(9)]]), 11);
    expect(weak.map((i) => i.message).join(" ")).toMatch(/needs 9 or more/);
    expect(weak.some((i) => i.episodes.includes(12))).toBe(true);
    // moving the paywall to 10 makes ep 9 the one that must be the half-reveal
    expect(paywallStrongest(beats, new Map(), 10)[0].message).toMatch(/Episode 9/);
  });

  it("flags characters absent for more than 10 episodes", () => {
    const beats = range(1, 20).map((n) => beat(n, { characters: n === 1 || n === 15 ? ["c1"] : ["c2"] }));
    const issues = characterAbsence(beats, [{ id: "c1", name: "Meera" }, { id: "c2", name: "Arjun" }]);
    expect(issues.map((i) => i.message)).toEqual(["Meera is absent from episode 2 to 14 (13 episodes)."]);
  });

  it("flags twists with no earlier setup and unknown twist ids", () => {
    const beats = [beat(1, { twist_ids: ["T1"] }), beat(3, { twist_ids: ["T1"] }), beat(5, { twist_ids: ["T2"] }), beat(6, { twist_ids: ["T9"] })];
    const issues = twistsWithoutSetup(beats, ["T1", "T2"]);
    expect(issues.map((i) => i.episodes)).toEqual([[5], [6]]);
  });

  it("runs every rule together", () => {
    const beats = range(1, 12).map((n) => beat(n));
    expect(runBeatRules({ beats, paywallEpisode: 11 }).some((r) => r.rule === "paywall_strongest")).toBe(true);
  });
});

describe("planner helpers", () => {
  it("builds retention data with zones", () => {
    const data = retentionData(
      range(1, 12).map((n) => ({ number: n, beat: { tension: n }, score: n === 10 ? { hook_score: 8, cliffhanger_score: 9 } : null })),
      11,
    );
    expect(data.find((d) => d.episode === 5)!.zone).toBe("dropoff");
    expect(data.find((d) => d.episode === 11)!.zone).toBe("paywall");
    expect(data.find((d) => d.episode === 2)!.zone).toBe("free");
    expect(data.find((d) => d.episode === 12)!.zone).toBe("paid");
    expect(data[9]).toMatchObject({ hook: 8, cliffhanger: 9 });
  });

  it("diffs beats field by field", () => {
    const d = beatDiff(base as never, { ...base, cliffhanger: { ...base.cliffhanger, text: "Naya" } } as never);
    expect(d).toEqual([{ field: "cliffhanger.text", before: base.cliffhanger.text, after: "Naya" }]);
  });

  it("forces structural anchors on the allocation", () => {
    const a = normaliseAllocation({ episodes: [{ number: 5, act: 1, arc_role: "breather", focus: "x" }] }, 12, 11);
    expect(a.episodes).toHaveLength(12);
    expect(a.episodes[4].arc_role).toBe("dropoff_guard");
    expect(a.episodes[9].arc_role).toBe("paywall_halfreveal");
    expect(a.episodes[11].arc_role).toBe("finale");
    expect(a.episodes[0].arc_role).toBe("setup");
  });

  it("maps character names to ids", () => {
    const b = normaliseCharacters({ ...base, characters: ["arjun yadav", "id-2", "Ghost"] }, [
      { id: "id-1", name: "Arjun Yadav" },
      { id: "id-2", name: "Meera" },
    ]);
    expect(b.characters).toEqual(["id-1", "id-2"]);
  });

  it("renders the beat prompts", () => {
    const reg = createPromptRegistry("prompts");
    const common = {
      episode_count: 12, episode_seconds_min: 60, episode_seconds_max: 90, free_episodes: 10, paywall_episode: 11,
      paywall_minus_one: 10, midpoint_episode: 6, language_label: "Hinglish", register_description: "everyday",
      content_rules: "brand-safe", bible_summary: "LOGLINE: x", characters_list: "id-1: Arjun",
    };
    const g = reg.render("beats.generate", { ...common, from: 1, to: 10, allocation_json: "[]", previous_summary: null, recent_cliffhanger_types: "none yet" });
    expect(g.system).toContain("Episode 10 is the");
    expect(g.user).not.toContain("Story so far");
    const a = reg.render("beats.allocate", common);
    expect(a.user).toContain("exactly\n12 items");
    const f = reg.render("beats.fix", { ...common, previous_json: "{}", next_json: "{}", beat_json: "{}", score_json: "{}", instruction: null });
    expect(f.system).toContain("paywall at episode 11");
  });
});
