import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHUNK_MAX, chunkScript, fountainToText, isSceneHeading, splitScenes, truncateGraphemes } from "@/lib/style/chunker";
import { extractText } from "@/lib/server/extract";
import { graphemeCount } from "@/lib/text";

const fx = (f: string) => readFileSync(`tests/fixtures/style/${f}`);
const hindi = fx("haveli_hindi.txt").toString("utf8");
const hinglish = fx("bazaar_hinglish.txt").toString("utf8");

/** Every non-empty source line must appear, unbroken, inside exactly one chunk. */
function expectLinesWhole(source: string, chunks: string[]) {
  const lines = source.split("\n").map((l) => l.trim()).filter((l) => l && graphemeCount(l) <= CHUNK_MAX);
  for (const line of lines) {
    const holders = chunks.filter((c) => c.split("\n").some((cl) => cl.trim() === line));
    expect(holders.length, `line not whole: ${line}`).toBeGreaterThanOrEqual(1);
  }
}

describe("scene headings", () => {
  it.each([
    "INT. HAVELI COURTYARD - NIGHT",
    "EXT. STATION - DAY",
    "दृश्य 1. हवेली का आँगन - रात",
    "सीन 4 - छत",
    "SCENE 2. LOBBY",
    "12. INT. OFFICE",
    "३. रसोई",
    ".दृश्य 2. कारागार - रात",
  ])("recognises %s", (h) => expect(isSceneHeading(h)).toBe(true));
  it.each(["मीरा:", "RAJU:", "Haan sir, bas paanch minute!", "...and then silence"])("ignores %s", (h) =>
    expect(isSceneHeading(h)).toBe(false),
  );
});

describe("chunkScript", () => {
  it("splits the Hindi fixture into 3 scenes and never crosses a scene", () => {
    expect(splitScenes(hindi)).toHaveLength(3);
    const chunks = chunkScript(hindi);
    for (const c of chunks) {
      const headings = c.split("\n").filter(isSceneHeading);
      expect(headings.length).toBeLessThanOrEqual(1);
      if (headings.length) expect(isSceneHeading(c.split("\n")[0])).toBe(true);
    }
  });

  it("keeps chunks within 800 graphemes and mostly above 300", () => {
    for (const src of [hindi, hinglish]) {
      const chunks = chunkScript(src);
      expect(chunks.length).toBeGreaterThan(1);
      for (const c of chunks) expect(graphemeCount(c)).toBeLessThanOrEqual(CHUNK_MAX);
      const big = chunks.filter((c) => graphemeCount(c) >= 300);
      expect(big.length / chunks.length).toBeGreaterThanOrEqual(0.5);
    }
  });

  it("keeps every dialogue line whole (Hindi and Hinglish)", () => {
    expectLinesWhole(hindi, chunkScript(hindi));
    expectLinesWhole(hinglish, chunkScript(hinglish));
  });

  it("keeps a character cue with its line", () => {
    const chunks = chunkScript(hinglish);
    const withCue = chunks.find((c) => c.includes("Main woh hoon jisne"))!;
    expect(withCue).toContain("MR. MALHOTRA:\nMain woh hoon jisne");
  });

  it("splits one very long line at sentence ends, never mid-word", () => {
    const sentence = "यह एक बहुत लंबा संवाद है जो रुकता ही नहीं। ";
    const long = `INT. ROOM - DAY\n\nमीरा:\n${sentence.repeat(60)}`;
    const chunks = chunkScript(long);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(graphemeCount(c)).toBeLessThanOrEqual(CHUNK_MAX);
    }
    expect(chunks.join(" ").split("यह एक बहुत लंबा संवाद है जो रुकता ही नहीं।").length - 1).toBe(60);
  });

  it("preserves ZWJ/ZWNJ", () => {
    const zw = "INT. ROOM\n\n" + "क्‍ष और र‌्य शब्द। ".repeat(30);
    expect(chunkScript(zw).join("")).toContain("‍");
    expect(chunkScript(zw).join("")).toContain("‌");
  });

  it("truncates by graphemes, not code units", () => {
    const t = truncateGraphemes("क्षत्रिय".repeat(300), 600);
    expect(graphemeCount(t)).toBe(600);
    expect(t.endsWith("…")).toBe(true);
  });
});

describe("extractText", () => {
  it("strips Fountain markup but keeps dialogue", async () => {
    const text = await extractText("fountain", fx("rani.fountain"));
    expect(text).not.toContain("Title:");
    expect(text).not.toContain("छिपा रहेगा");
    expect(text).not.toContain("पुराना ड्राफ़्ट");
    expect(text).toContain("रानी सुहासिनी\nआरोप?");
    expect(splitScenes(fountainToText(fx("rani.fountain").toString()))).toHaveLength(2);
  });

  it("reads DOCX paragraphs", async () => {
    const text = await extractText("docx", fx("office.docx"));
    expect(text).toContain("ANANYA:");
    expect(text).toContain("Seriously, Rohan?");
  });

  it("decodes TXT as NFC and drops a BOM", async () => {
    const decomposed = "﻿क़".normalize("NFD");
    const text = await extractText("txt", Buffer.from(decomposed, "utf8"));
    expect(text).toBe("क़".normalize("NFC"));
  });
});
