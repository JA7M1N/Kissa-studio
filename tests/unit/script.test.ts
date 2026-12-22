import { describe, expect, it } from "vitest";
import { draftOutputSchema, scriptContentSchema } from "@/lib/schemas/script";
import { mergeRegisterPass, normaliseBlocks, plainText, wrongScriptShare } from "@/lib/script/checks";
import { estimate, lengthVerdict } from "@/lib/script/length";
import { charsPerSecond, scriptForSeries } from "@/lib/languages";
import { graphemeCount } from "@/lib/text";
import hi from "../fixtures/scripts/hi.json";
import hinglishLatn from "../fixtures/scripts/hinglish-latn.json";
import hinglishDeva from "../fixtures/scripts/hinglish-deva.json";
import ta from "../fixtures/scripts/ta.json";
import wrong from "../fixtures/scripts/wrong-script.json";

const chars = [
  { id: "c-meera", name_roman: "Meera", name_native: "मीरा" },
  { id: "c-arjun", name_roman: "Arjun Yadav", name_native: "अर्जुन" },
  { id: "c-vikram", name_roman: "Vikram Singh", name_native: "विक्रम" },
];

describe("script fixtures", () => {
  it.each([
    ["hi", hi, "hi", null, "Deva"],
    ["hinglish (Roman)", hinglishLatn, "hinglish", "Latn", "Latn"],
    ["hinglish (Devanagari)", hinglishDeva, "hinglish", "Deva", "Deva"],
    ["ta", ta, "ta", null, "Taml"],
  ] as const)("%s parses, normalises and passes the script check", (_n, fx, lang, sys, expected) => {
    const out = draftOutputSchema.parse(fx);
    const script = scriptForSeries(lang, sys);
    expect(script).toBe(expected);
    expect(wrongScriptShare(out.blocks, script, script !== "Latn")).toBeLessThan(0.2);
    const { blocks } = normaliseBlocks(out.blocks, chars);
    expect(blocks.filter((b) => b.type === "hook_marker")).toHaveLength(1);
    expect(blocks.filter((b) => b.type === "cliffhanger_marker")).toHaveLength(1);
    expect(new Set(blocks.map((b) => b.id)).size).toBe(blocks.length);
    const content = scriptContentSchema.parse({ blocks, language: lang, script, est_total_ms: estimate(blocks, 14).total });
    expect(content.est_total_ms).toBeGreaterThan(0);
  });

  it("flags Romanised Tamil as wrong script even though English words are allowed", () => {
    expect(wrongScriptShare(draftOutputSchema.parse(wrong).blocks, "Taml", true)).toBeCloseTo(0.6);
    expect(wrongScriptShare(draftOutputSchema.parse(wrong).blocks, "Taml", false)).toBe(1);
  });

  it("flags Devanagari dialogue in a Roman-script Hinglish series", () => {
    expect(wrongScriptShare(draftOutputSchema.parse(hinglishDeva).blocks, "Latn", false)).toBeGreaterThan(0.5);
  });
});

describe("normaliseBlocks", () => {
  it("maps names to character ids and inserts missing markers", () => {
    const { blocks, autoMarkers } = normaliseBlocks(draftOutputSchema.parse(hinglishLatn).blocks, chars);
    expect(autoMarkers).toEqual(["hook_marker", "cliffhanger_marker"]);
    const hookAt = blocks.findIndex((b) => b.type === "hook_marker");
    expect(hookAt).toBe(3); // scene, action, dialogue → marker
    expect(blocks.at(-2)?.type).toBe("cliffhanger_marker");
    const d = blocks.filter((b) => b.type === "dialogue");
    expect(d.map((b) => b.type === "dialogue" && b.character_id)).toEqual(["c-vikram", "c-arjun", "c-vikram"]);
  });

  it("keeps the model's ids when unique and fills the rest", () => {
    const { blocks } = normaliseBlocks(
      [
        { id: "x", type: "scene", text: "A" },
        { id: "x", type: "action", text: "B" },
        { type: "dialogue", character: "Nobody", text: "Hi" },
      ],
      chars,
    );
    expect(blocks.map((b) => b.id)).toEqual(["x", "b1", "b2", "b3", "b4"]);
    const d = blocks.find((b) => b.type === "dialogue");
    expect(d?.type === "dialogue" && d.character_id).toBeNull();
  });
});

describe("length guard", () => {
  it("estimates dialogue by graphemes at the language rate and 2 s per action", () => {
    const { blocks } = normaliseBlocks(draftOutputSchema.parse(hi).blocks, chars);
    const { total, blocks: withMs } = estimate(blocks, 14);
    const dialogue = withMs.filter((b) => b.type === "dialogue");
    const expected = dialogue.reduce((a, b) => a + Math.round((graphemeCount(b.type === "dialogue" ? b.text : "") / 14) * 1000), 0);
    expect(total).toBe(expected + 2 * 2000 + 1500);
    expect(dialogue.every((b) => b.type === "dialogue" && (b.est_ms ?? 0) > 0)).toBe(true);
  });

  it("uses the workspace speech rate when sane", () => {
    expect(charsPerSecond("hi", { hi: 12 })).toBe(12);
    expect(charsPerSecond("hi", { hi: 500 })).toBe(14);
    expect(charsPerSecond("ta", null)).toBe(14);
  });

  it("allows 15% either side of the target range", () => {
    expect(lengthVerdict(52_000, 60_000, 120_000)).toBe("ok");
    expect(lengthVerdict(50_000, 60_000, 120_000)).toBe("too_short");
    expect(lengthVerdict(137_000, 60_000, 120_000)).toBe("ok");
    expect(lengthVerdict(139_000, 60_000, 120_000)).toBe("too_long");
  });
});

describe("register pass merge", () => {
  const { blocks } = normaliseBlocks(draftOutputSchema.parse(ta).blocks, chars);
  const dlg = blocks.filter((b) => b.type === "dialogue");

  it("replaces dialogue text by id only", () => {
    const pass = [{ id: dlg[0].id, type: "dialogue" as const, character: "Kavya", text: "இது அப்பா கையெழுத்து தானே டா?" }, { id: "b1", type: "scene" as const, text: "CHANGED" }];
    const merged = mergeRegisterPass(blocks, pass, graphemeCount)!;
    expect(merged.find((b) => b.id === dlg[0].id)).toMatchObject({ text: "இது அப்பா கையெழுத்து தானே டா?" });
    expect(merged.find((b) => b.type === "scene")).toMatchObject({ text: "INT. VEEDU - NIGHT" });
  });

  it("rejects a pass that changes dialogue length by more than 10%", () => {
    const pass = dlg.map((b) => ({ ...b, text: `${b.type === "dialogue" ? b.text : ""} ${"மிக நீளமான வரி ".repeat(5)}` }));
    expect(mergeRegisterPass(blocks, pass, graphemeCount)).toBeNull();
  });
});

describe("plainText", () => {
  it("renders scene, dialogue and on-screen text", () => {
    const { blocks } = normaliseBlocks(draftOutputSchema.parse(hi).blocks, chars);
    const t = plainText(blocks);
    expect(t).toContain("Meera [फुसफुसाते हुए]: इतनी रात को कौन आया है?");
    expect(t).toContain("[ON SCREEN] अगला एपिसोड");
  });
});
