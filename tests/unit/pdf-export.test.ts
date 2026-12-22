/** PDF smoke test: real Chromium, embedded Noto fonts, Devanagari in the text layer. */
import { extractText, getDocumentProxy } from "unpdf";
import { beforeAll, describe, expect, it } from "vitest";
import type { ExportData } from "@/lib/exports/types";
import { chromiumPdf, renderPdf, scriptsIn } from "@/worker/exports/pdf";
import { scriptHtml } from "@/worker/exports/pdf-template";
import { fontCss } from "@/worker/exports/fonts";

const data: ExportData = {
  series: { id: "s", title: "हवेली के राज़", language: "hi", script: "Deva", genre: null, logline: null },
  studio: "Kissa Test Studio",
  credited_writers: ["Asha Rao"],
  ai_disclosure: "AI-assisted drafting disclosed.",
  include_beats: false,
  watermark: "CONFIDENTIAL",
  episodes: [
    {
      id: "e1",
      number: 1,
      title: "क्षमा",
      status: "approved",
      version_id: "v",
      version_no: 3,
      ai_share_pct: 60,
      est_total_ms: 72000,
      beat: null,
      shots: null,
      blocks: [
        { id: "b1", type: "scene", text: "INT. HAVELI - NIGHT" },
        { id: "h", type: "hook_marker" },
        { id: "b2", type: "dialogue", character: "Meera", text: "क्षमा करो, त्रिशूल और ज्ञान दोनों यहीं हैं।" },
        { id: "c", type: "cliffhanger_marker" },
      ],
    },
  ],
  bible: {},
  exported_at: "2026-12-23T00:00:00.000Z",
};

let canLaunch = false;
beforeAll(async () => {
  try {
    const { chromium } = await import("playwright");
    const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
    await b.close();
    canLaunch = true;
  } catch {
    canLaunch = false;
  }
}, 60_000);

describe("PDF export", () => {
  it("embeds only the fonts the document needs", () => {
    expect(scriptsIn(data).sort()).toEqual(["Deva", "Latn"]);
    const f = fontCss(["Deva"]);
    expect(f.family).toMatch(/^"Kissa Deva","Kissa Latn"/);
    expect(f.css.match(/@font-face/g)).toHaveLength(4);
  });

  it("escapes HTML in script text and sets lang", () => {
    const html = scriptHtml({ ...data, episodes: [{ ...data.episodes[0], blocks: [{ id: "x", type: "action", text: "<script>alert(1)</script>" }] }] }, { css: "", family: "x" });
    expect(html).toContain('<html lang="hi">');
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("Written by: Asha Rao");
  });

  it("prints Devanagari with embedded Noto fonts", async (ctx) => {
    if (!canLaunch) ctx.skip();
    const pdf = await renderPdf(data, chromiumPdf);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(pdf)), { mergePages: true });
    expect(text.normalize("NFC")).toContain("क्षमा");
    expect(text).toContain("Asha Rao");
    // fonts are embedded subsets of our Noto faces (no fallback tofu font)
    expect(pdf.toString("latin1")).toMatch(/NotoSansDevanagari/);
  }, 60_000);
});
