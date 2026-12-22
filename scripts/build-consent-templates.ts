/**
 * Render templates/consent/{en,hi}.md to public/templates/consent-{en,hi}.pdf with headless
 * Chromium and embedded Noto fonts (correct Devanagari shaping). Re-run after editing a template:
 *   CHROMIUM_PATH=/opt/pw-browsers/chromium pnpm consent:templates
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromiumPdf } from "@/worker/exports/pdf";
import { fontCss } from "@/worker/exports/fonts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const inline = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");

/** Just enough Markdown for the templates: #/## headings, - lists, - [ ] boxes, paragraphs, **bold**. */
export function templateHtml(md: string, lang: string): string {
  const out: string[] = [];
  let list = false;
  for (const line of md.split("\n")) {
    const t = line.trim();
    if (t.startsWith("- ")) {
      if (!list) out.push("<ul>");
      list = true;
      out.push(`<li>${inline(t.slice(2)).replace(/^\[ \] /, '<span class="box"></span>')}</li>`);
      continue;
    }
    if (list) out.push("</ul>");
    list = false;
    if (!t) continue;
    if (t.startsWith("## ")) out.push(`<h2>${inline(t.slice(3))}</h2>`);
    else if (t.startsWith("# ")) out.push(`<h1>${inline(t.slice(2))}</h1>`);
    else out.push(`<p>${inline(t)}</p>`);
  }
  if (list) out.push("</ul>");
  const fonts = fontCss(lang === "hi" ? ["Deva", "Latn"] : ["Latn"]);
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>${fonts.css}
body{font-family:${fonts.family};font-size:11.5pt;line-height:1.55;margin:18mm 16mm;color:#111}
h1{font-size:18pt;margin:0 0 12pt}h2{font-size:13pt;margin:16pt 0 6pt}p{margin:6pt 0}ul{margin:4pt 0;padding-left:16pt}
li{margin:3pt 0;list-style:none}.box{display:inline-block;width:10pt;height:10pt;border:1px solid #333;margin-right:6pt;vertical-align:-1pt}
</style></head><body>${out.join("\n")}</body></html>`;
}

async function main() {
  for (const lang of ["en", "hi"]) {
    const md = readFileSync(path.join(process.cwd(), "templates/consent", `${lang}.md`), "utf8");
    const pdf = await chromiumPdf(templateHtml(md, lang));
    writeFileSync(path.join(process.cwd(), "public/templates", `consent-${lang}.pdf`), pdf);
    console.log(`public/templates/consent-${lang}.pdf (${Math.round(pdf.length / 1024)} KB)`);
  }
}

if (process.argv[1]?.endsWith("build-consent-templates.ts")) void main();
