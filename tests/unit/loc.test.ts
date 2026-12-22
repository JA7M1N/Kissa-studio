/** Localization pure helpers: glossary locking, line flags, SRT building and validation. */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lineFlags } from "@/lib/loc/flags";
import { lockGlossary, restoreGlossary } from "@/lib/loc/glossary";
import { buildCues, DEFAULT_SRT, formatTime, toAss, toSrt, validateSrt, wrap, type TimedLine } from "@/lib/loc/srt";
import { readingSpeedCap, sarvamCode, subtitleLineLimit } from "@/lib/languages";
import { graphemes, graphemeCount } from "@/lib/text";

const terms = [
  { id: "t1", term_native: "मीरा", term_roman: "Meera" },
  { id: "t2", term_native: "राजगढ़ महल", term_roman: "Rajgarh Palace" },
  { id: "t3", term_native: "राजगढ़", term_roman: "Rajgarh" },
];

describe("glossary locking", () => {
  it("round-trips names through placeholders, longest form first", () => {
    const { text, map } = lockGlossary("मीरा, राजगढ़ महल में आओ। Meera, Rajgarh se door raho.", terms);
    expect(text).not.toMatch(/मीरा|राजगढ़|Meera|Rajgarh/);
    expect(Object.values(map).sort()).toEqual(["t1", "t2", "t3"]);
    const render = (id: string) => ({ t1: "மீரா", t2: "ராஜ்கர் அரண்மனை", t3: "ராஜ்கர்" })[id] ?? null;
    const out = restoreGlossary(text, map, render, () => "?");
    expect(out.missing).toBe(false);
    expect(out.text).toBe("மீரா, ராஜ்கர் அரண்மனை में आओ। மீரா, ராஜ்கர் se door raho.");
  });

  it("matches Latin forms as whole words only, case-insensitively", () => {
    const { text } = lockGlossary("MEERA and Meerabai", [terms[0]]);
    expect(text.startsWith("⟦G")).toBe(true);
    expect(text).toContain("Meerabai");
  });

  it("flags a dropped placeholder or a term with no rendering", () => {
    const { map } = lockGlossary("मीरा आओ", terms);
    expect(restoreGlossary("Come here", map, () => "Meera", () => "?").missing).toBe(true);
    const { text, map: m2 } = lockGlossary("मीरा आओ", terms);
    const r = restoreGlossary(text, m2, () => null, () => "Meera");
    expect(r).toEqual({ text: "Meera आओ", missing: true });
  });
});

describe("line flags", () => {
  it("flags length over 125%, wrong script and empty", () => {
    expect(lineFlags({ source: "चलो", target: "", targetScript: "Taml" })).toEqual(["empty"]);
    expect(lineFlags({ source: "चलो चलें", target: "போகலாம்", targetScript: "Taml" })).toEqual([]);
    expect(lineFlags({ source: "चलो", target: "போகலாம் போகலாம்", targetScript: "Taml" })).toContain("length_over");
    expect(lineFlags({ source: "चलो चलें अब यहाँ से", target: "चलो चलें अब", targetScript: "Taml" })).toContain("wrong_script");
    expect(lineFlags({ source: "x", target: "y", targetScript: "Latn", glossaryMissing: true })).toEqual(["glossary_missing"]);
  });

  it("allows English loanwords inside Indic lines", () => {
    expect(lineFlags({ source: "मेरा फ़ोन कहाँ है, बोलो अभी", target: "என் phone எங்கே, சொல்லு", targetScript: "Taml" })).toEqual([]);
  });

  it("respects a workspace length ratio", () => {
    expect(lineFlags({ source: "abcd", target: "abcdef", targetScript: "Latn", lengthRatio: 1.5 })).toEqual([]);
  });
});

describe("language helpers", () => {
  it("maps Sarvam codes and subtitle limits", () => {
    expect(sarvamCode("hinglish")).toBe("hi-IN");
    expect(sarvamCode("od")).toBe("od-IN");
    expect(subtitleLineLimit("Latn")).toBe(42);
    expect(subtitleLineLimit("Taml")).toBe(36);
    expect(subtitleLineLimit("Deva", { Deva: 30 })).toBe(30);
    expect(readingSpeedCap("en-IN")).toBe(20);
    expect(readingSpeedCap("ta", { ta: 15 })).toBe(15);
  });
});

const golden = (name: string, actual: string) => {
  const file = path.join(__dirname, "../fixtures/srt", name);
  if (process.env.UPDATE_GOLDEN) writeFileSync(file, actual);
  expect(actual).toBe(readFileSync(file, "utf8"));
};

const hiLines: TimedLine[] = [
  { text: "तुमने मेरी माँ की अंगूठी चुराई, और अब तुम इसी घर में बहू बनकर आई हो?", start_ms: 0, end_ms: 4200, speaker: "मीरा" },
  { text: "क्षमा कीजिए।", start_ms: 4200, end_ms: 5000, speaker: "अर्जुन" },
  { text: "कल सुबह तक सच सामने आ जाएगा।", start_ms: 7000, end_ms: 9500, speaker: "दादी", prefix_speaker: true },
];
const taLines: TimedLine[] = [
  { text: "நீ என் அம்மாவின் மோதிரத்தைத் திருடினாய், இப்போ இந்த வீட்டுக்கே மருமகளா வந்திருக்கியா?", start_ms: 0, end_ms: 5200, speaker: "மீரா" },
  { text: "மன்னிச்சிடுங்க.", start_ms: 5200, end_ms: 6400, speaker: "அர்ஜுன்" },
];
const romanLines: TimedLine[] = [
  { text: "Tumne meri maa ki angoothi churayi, aur ab tum isi ghar mein bahu bankar aayi ho?", start_ms: 0, end_ms: 4200, speaker: "Meera" },
  { text: "Kshama kijiye.", start_ms: 4200, end_ms: 5000, speaker: "Arjun" },
];

describe("SRT", () => {
  it("formats times", () => {
    expect(formatTime(3_723_045)).toBe("01:02:03,045");
  });

  it("matches the Hindi golden file and passes validation", () => {
    const srt = toSrt(buildCues(hiLines, DEFAULT_SRT));
    golden("hi.srt", srt);
    expect(validateSrt(srt, DEFAULT_SRT)).toEqual([]);
    expect(srt).toContain("दादी: कल सुबह");
  });

  it("matches the Tamil and Roman golden files", () => {
    golden("ta.srt", toSrt(buildCues(taLines, DEFAULT_SRT)));
    golden("hi-roman.srt", toSrt(buildCues(romanLines, { ...DEFAULT_SRT, maxChars: 42, cpsCap: 20 })));
  });

  it("supports BOM and CRLF", () => {
    const srt = toSrt(buildCues(romanLines.slice(1)), { bom: true, crlf: true });
    expect(srt.startsWith("\uFEFF1\r\n00:00:04,200 --> ")).toBe(true);
    expect(validateSrt(srt)).toEqual([]);
  });

  it("stretches short lines to the 1 s minimum and caps cues at 6 s", () => {
    const cues = buildCues([
      { text: "हाँ", start_ms: 0, end_ms: 300 },
      { text: "ठीक है", start_ms: 3000, end_ms: 12000 },
    ]);
    expect(cues[0].end_ms - cues[0].start_ms).toBe(1000);
    expect(cues[1].end_ms - cues[1].start_ms).toBe(6000);
  });

  it("validator catches overlaps, long lines, too many lines and fast reading", () => {
    const bad = ["1", "00:00:00,000 --> 00:00:02,000", "पहली", "", "2", "00:00:01,500 --> 00:00:02,000", "a".repeat(50), "b", "c", ""].join("\n");
    const kinds = validateSrt(bad).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["overlap", "too_long", "too_many_lines", "too_fast", "too_short"]));
    expect(validateSrt("1\nnot a time\nx").map((e) => e.kind)).toEqual(["parse"]);
  });

  it("never splits a grapheme when wrapping (property)", () => {
    const pool = ["क्षमा", "कीजिए", "स्त्री", "ज़िंदगी", "मोதிரம்", "ಕನ್ನಡ", "ক্ষমা", "ਪੰਜਾਬ", "👩‍👧", "क्‍ष", "x", "OK!", "—"];
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let i = 0; i < 300; i++) {
      const n = 1 + Math.floor(rnd() * 25);
      const text = Array.from({ length: n }, () => pool[Math.floor(rnd() * pool.length)]).join(rnd() < 0.2 ? "" : " ");
      const max = 4 + Math.floor(rnd() * 30);
      const lines = wrap(text, max);
      const original = graphemes(text.replace(/\s+/g, ""));
      expect(graphemes(lines.join("").replace(/\s+/g, ""))).toEqual(original);
      for (const l of lines) expect(graphemeCount(l)).toBeLessThanOrEqual(max);
    }
  });

  it("writes an ASS sidecar with the script font", () => {
    const ass = toAss(buildCues(hiLines), { font: "Noto Sans Devanagari" });
    expect(ass).toContain("Style: Default,Noto Sans Devanagari,");
    expect(ass).toContain("Dialogue: 0,0:00:00.00,");
    expect(ass).toContain("\\N");
  });
});
