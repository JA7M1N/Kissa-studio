import { describe, expect, it } from "vitest";
import hinglish from "../fixtures/bible/hinglish.json";
import hindi from "../fixtures/bible/hindi.json";
import { STEP_OUTPUT_SCHEMAS, BIBLE_CHAIN, bibleSectionsSchema } from "@/lib/schemas/bible";
import { bibleVars, planSteps } from "@/lib/server/bible";
import { createPromptRegistry } from "@/lib/server/llm/promptRegistry";
import { createSeriesInput, describeRegister } from "@/lib/series-options";
import { TROPES } from "@/lib/tropes";
import type { SeriesWithFormat } from "@/lib/server/series";

const fixtures = { hinglish, hindi } as Record<string, Record<string, unknown>>;

describe("bible schemas", () => {
  for (const [name, fx] of Object.entries(fixtures)) {
    it(`accepts every step of the ${name} fixture`, () => {
      for (const step of BIBLE_CHAIN) {
        const r = STEP_OUTPUT_SCHEMAS[step].safeParse(fx[step]);
        expect(r.success, `${name}.${step}: ${r.success ? "" : JSON.stringify(r.error.issues)}`).toBe(true);
      }
    });
  }

  it("rejects a premise without exactly 3 logline options", () => {
    const bad = { ...hinglish.premise, logline_options: ["only one"] };
    expect(STEP_OUTPUT_SCHEMAS.premise.safeParse(bad).success).toBe(false);
  });

  it("rejects fewer than 4 characters and more than 4 acts", () => {
    expect(
      STEP_OUTPUT_SCHEMAS.characters.safeParse({ characters: hinglish.characters.characters.slice(0, 3) }).success,
    ).toBe(false);
    const acts = [...hinglish.world_arc.acts, { act: 4, summary: "x", episode_range_hint: "61-70" }];
    expect(STEP_OUTPUT_SCHEMAS.world_arc.safeParse({ ...hinglish.world_arc, acts }).success).toBe(false);
  });

  it("keeps Devanagari names intact in the stored sections", () => {
    const parsed = bibleSectionsSchema.parse({ characters: hinglish.characters.characters });
    expect(parsed.characters![0].name_native).toBe("अर्जुन यादव");
    expect(parsed.characters![0].name_roman).toBe("Arjun Yadav");
  });
});

describe("planSteps", () => {
  it("runs all sections then consistency by default", () => {
    expect(planSteps(undefined, [])).toEqual(["premise", "characters", "world_arc", "twists", "glossary", "consistency"]);
  });
  it("never includes locked sections, even when requested", () => {
    expect(planSteps(["characters", "world_arc"], ["characters"])).toEqual(["world_arc", "consistency"]);
    expect(planSteps(undefined, ["premise", "characters"])).toEqual(["world_arc", "twists", "glossary", "consistency"]);
  });
});

describe("series input", () => {
  const base = { concept: "Ek gareeb delivery boy ko pata chalta hai ki woh waaris hai", genre: "underdog_rise", language: "hinglish" };
  it("applies register defaults", () => {
    const v = createSeriesInput.parse(base);
    expect(v.register).toMatchObject({ formality: "everyday", code_mix_pct: 30, dialect: "none" });
  });
  it("allows dialects only for Hindi", () => {
    expect(createSeriesInput.safeParse({ ...base, register: { dialect: "bhojpuri" } }).success).toBe(false);
    expect(createSeriesInput.safeParse({ ...base, language: "hi", register: { dialect: "bhojpuri" } }).success).toBe(true);
  });
  it("rejects unknown tropes", () => {
    expect(createSeriesInput.safeParse({ ...base, tropes: ["vampire_romance"] }).success).toBe(false);
    expect(createSeriesInput.safeParse({ ...base, tropes: ["secret_identity", "underdog_rise"] }).success).toBe(true);
  });
  it("describes the register in plain words", () => {
    expect(describeRegister("hinglish", { code_mix_pct: 40, formality: "street" }, "Latn")).toContain("40% English");
    expect(describeRegister("hinglish", {}, "Deva")).toContain("Devanagari");
  });
  it("has the tropes from the brief", () => {
    expect(TROPES.map((t) => t.key)).toEqual(
      expect.arrayContaining(["hidden_powers", "reincarnation", "divine_weapon", "contract_marriage", "mythological_twist"]),
    );
  });
});

describe("bible prompts", () => {
  const reg = createPromptRegistry("prompts");
  const series = {
    id: "s1",
    language: "hinglish",
    script_system: "Latn",
    register: { formality: "everyday", setting: "small-town", generation: "genz", code_mix_pct: 40, profanity: "none", dialect: "none" },
    content_rules: ["brand_safe", "no_real_person_references"],
    adapt_from: null,
    concept: "Ek gareeb delivery boy ko pata chalta hai ki woh ek shaahi parivaar ka waaris hai",
    logline: null,
    genre: "underdog_rise",
    tropes: ["underdog_rise", "secret_identity"],
    format: { episode_count: 60, episode_seconds_min: 60, episode_seconds_max: 120, free_episodes: 10, paywall_episode: 11 },
  } as unknown as SeriesWithFormat;
  const ctx = {
    instructions: null,
    premise_json: JSON.stringify(hinglish.premise),
    characters_json: JSON.stringify(hinglish.characters.characters),
    world_arc_json: JSON.stringify(hinglish.world_arc),
    current_json: null,
    bible_json: JSON.stringify({ premise: hinglish.premise }),
  };

  for (const step of BIBLE_CHAIN) {
    it(`renders bible.${step}`, () => {
      const p = reg.render(`bible.${step}`, { ...bibleVars(series), ...ctx });
      expect(p.system + p.user).not.toContain("{{");
      expect({ system: p.system, user: p.user }).toMatchSnapshot();
    });
  }

  it("adds adaptation instructions only when adapting a format", () => {
    const plain = reg.render("bible.premise", { ...bibleVars(series), ...ctx });
    expect(plain.system).not.toContain("Adapt the source format");
    const adapted = reg.render("bible.premise", {
      ...bibleVars({ ...series, adapt_from: "Chinese CEO revenge drama" } as SeriesWithFormat),
      ...ctx,
    });
    expect(adapted.system).toContain('Adapt the source format "Chinese CEO revenge drama"');
    expect(adapted.user).toContain("adaptation_notes");
  });

  it("asks for the paywall half-reveal one episode before the paywall", () => {
    const p = reg.render("bible.world_arc", { ...bibleVars(series), ...ctx });
    expect(p.system).toContain("Episode 10 must end on the strongest half-reveal");
  });
});
