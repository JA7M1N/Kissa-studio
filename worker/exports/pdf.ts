/** HTML -> PDF with headless Chromium (Playwright). Correct Indic shaping comes from HarfBuzz in Chromium. */
import { scriptCounts } from "@/lib/text";
import type { ExportData } from "@/lib/exports/types";
import { fontCss } from "./fonts";
import { scriptHtml } from "./pdf-template";

export type PdfRenderer = (html: string) => Promise<Buffer>;

export const chromiumPdf: PdfRenderer = async (html) => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    const pdf = await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true });
    return Buffer.from(pdf);
  } finally {
    await browser.close();
  }
};

/** Scripts used anywhere in the export (for font embedding). */
export function scriptsIn(data: ExportData): string[] {
  const found = new Set<string>();
  const add = (t: string | null | undefined) => {
    if (!t) return;
    for (const k of Object.keys(scriptCounts(t))) found.add(k);
  };
  add(data.series.title);
  data.credited_writers.forEach(add);
  for (const e of data.episodes) {
    add(e.title);
    for (const b of e.blocks) {
      if ("text" in b) add(b.text);
      if (b.type === "dialogue") add(b.character);
    }
  }
  return [...found];
}

export async function renderPdf(data: ExportData, render: PdfRenderer = chromiumPdf): Promise<Buffer> {
  return render(scriptHtml(data, fontCss(scriptsIn(data))));
}
