import { describe, expect, it } from "vitest";
import { draftOutputSchema, type Block } from "@/lib/schemas/script";
import { normaliseBlocks } from "@/lib/script/checks";
import { fromEditorDoc, nextBlockType, otherSpeaker, toEditorDoc, type PMDoc } from "@/lib/script/convert";
import { aiSharePct, graphemeDiff, pairBlocks, wordDiff } from "@/lib/script/diff";
import { translit } from "@/lib/script/translit";
import hi from "../fixtures/scripts/hi.json";
import ta from "../fixtures/scripts/ta.json";

const chars = [
  { id: "c-meera", name_roman: "Meera", name_native: "मीरा" },
  { id: "c-arjun", name_roman: "Arjun", name_native: "अर्जुन" },
];
const blocksOf = (fx: unknown) => normaliseBlocks(draftOutputSchema.parse(fx).blocks, chars).blocks;

describe("editor JSON <-> script content", () => {
  it.each([
    ["Hindi", hi],
    ["Tamil", ta],
  ])("round-trips %s content exactly", (_n, fx) => {
    const blocks = blocksOf(fx);
    const back = fromEditorDoc(JSON.parse(JSON.stringify(toEditorDoc(blocks))) as PMDoc);
    // est_ms is derived, not stored in the editor
    expect(back).toEqual(blocks.map((b) => (b.type === "dialogue" ? { ...b, character_id: b.character_id ?? null, parenthetical: b.parenthetical ?? null } : b)));
  });

  it("keeps ZWJ/ZWNJ and NFC-normalises", () => {
    const zw = "क्‍ष और र‌्"; // contains ZWJ and ZWNJ
    const decomposed = "कि\u093C"; // nukta composed under NFC where applicable
    const doc: PMDoc = {
      type: "doc",
      content: [
        { type: "action", attrs: { id: "a" }, content: [{ type: "text", text: zw }] },
        { type: "action", attrs: { id: "b" }, content: [{ type: "text", text: decomposed }] },
      ],
    };
    const out = fromEditorDoc(doc);
    expect(out[0]).toMatchObject({ text: zw });
    expect((out[1] as { text: string }).text).toBe(decomposed.normalize("NFC"));
  });

  it("drops empty blocks, fixes duplicate ids and fills missing speakers", () => {
    const doc: PMDoc = {
      type: "doc",
      content: [
        { type: "scene", attrs: { id: "x" }, content: [{ type: "text", text: "INT. ROOM" }] },
        { type: "action", attrs: { id: "x" }, content: [{ type: "text", text: "  " }] },
        { type: "dialogue", attrs: { id: "x", character: "" }, content: [{ type: "text", text: "Hello" }] },
        { type: "hook_marker", attrs: { id: null } },
      ],
    };
    const out = fromEditorDoc(doc);
    expect(out).toHaveLength(3);
    expect(out[0].id).toBe("x");
    expect(new Set(out.map((b) => b.id)).size).toBe(3);
    expect(out[1]).toMatchObject({ type: "dialogue", character: "UNKNOWN" });
  });

  it("Tab cycles block types and Enter picks the other speaker in the scene", () => {
    expect(nextBlockType("scene")).toBe("action");
    expect(nextBlockType("onscreen_text")).toBe("scene");
    const list = [
      { type: "scene" },
      { type: "dialogue", character: "Meera", character_id: "c-meera" },
      { type: "dialogue", character: "Arjun", character_id: "c-arjun" },
      { type: "scene" },
      { type: "dialogue", character: "Arjun", character_id: "c-arjun" },
    ];
    expect(otherSpeaker(list, 2)).toEqual({ character: "Meera", character_id: "c-meera" });
    expect(otherSpeaker(list, 4)).toEqual({ character: "Arjun", character_id: "c-arjun" });
  });
});

describe("Indic-safe diff and AI share", () => {
  it("never splits a grapheme cluster", () => {
    const parts = graphemeDiff("क्षमा करो", "क्षत्रिय करो");
    for (const p of parts) expect(p.text.normalize("NFC")).toBe(p.text);
    expect(parts.map((x) => x.text).join("")).not.toContain("\uFFFD");
    // the conjunct क्ष is kept whole on the equal side
    expect(parts.find((x) => x.op === 0)?.text.startsWith("क्ष")).toBe(true);
  });

  it("word diff marks only the changed Tamil word", () => {
    const parts = wordDiff("இது அப்பாவோட கையெழுத்து", "இது அம்மாவோட கையெழுத்து");
    expect(parts.filter((p) => p.op === -1).map((p) => p.text)).toEqual(["அப்பாவோட"]);
    expect(parts.filter((p) => p.op === 1).map((p) => p.text)).toEqual(["அம்மாவோட"]);
  });

  it("ai_share_pct is 100 for an untouched draft and ~70 after rewriting 30% of lines", () => {
    const line = (i: number): Block => ({ id: `d${i}`, type: "dialogue", character: "Meera", text: `यह लाइन नंबर ${i} है और इसमें कुछ शब्द हैं` });
    const ai = Array.from({ length: 10 }, (_, i) => line(i));
    expect(aiSharePct(ai, ai)).toBe(100);
    const edited = ai.map((b, i) => (i < 3 && b.type === "dialogue" ? { ...b, text: "बिलकुल नया संवाद जो लेखक ने खुद लिखा, एकदम अलग शब्दों में यहाँ" } : b));
    const pct = aiSharePct(ai, edited);
    expect(pct).toBeGreaterThanOrEqual(62);
    expect(pct).toBeLessThanOrEqual(78);
    expect(aiSharePct(null, edited)).toBe(0);
  });

  it("pairs blocks by id, showing inserts and deletes", () => {
    const a: Block[] = [
      { id: "1", type: "scene", text: "INT. A" },
      { id: "2", type: "action", text: "Old" },
    ];
    const b: Block[] = [
      { id: "1", type: "scene", text: "INT. A" },
      { id: "3", type: "action", text: "New" },
    ];
    const rows = pairBlocks(a, b);
    expect(rows.map((r) => [r.id, r.left, r.right])).toEqual([
      ["1", "INT. A", "INT. A"],
      ["3", "", "New"],
      ["2", "Old", ""],
    ]);
  });
});

describe("Hindi transliteration input", () => {
  it("turns casual Roman Hindi into Devanagari", () => {
    expect(translit("kya haal hai, Meera?")).toBe("क्या हाल है, मीरा?");
    expect(translit("main ghar ja rahi hoon")).toBe("मैं घर जा रही हूं");
    expect(translit("Arjun bhaiya")).toBe("अर्जुन भैया");
  });
});
