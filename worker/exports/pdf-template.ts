/**
 * Script PDF as static HTML, printed by Chromium. Plain escaped templates rather than
 * React SSR: the worker runs with the react-server condition, where react-dom/server
 * is unavailable.
 */
import type { ExportData } from "@/lib/exports/types";
import { languageConfig } from "@/lib/languages";
import { LANGUAGE_LABELS } from "@/lib/series-options";

const CSS = `
@page { size: A4; margin: 20mm 18mm 20mm 14mm; }
* { box-sizing: border-box; }
body { margin: 0; font-size: 11.5pt; line-height: 1.55; color: #111; }
.title { height: 245mm; display: flex; flex-direction: column; justify-content: center; text-align: center; }
.title h1 { font-size: 26pt; margin: 0 0 6mm; }
.title p { margin: 2mm 0; }
.disclosure { margin-top: 12mm !important; font-size: 9.5pt; color: #444; }
.ep { break-before: page; padding-left: 22mm; }
.ep h2 { font-size: 15pt; margin: 0 0 1mm; }
.meta { color: #555; font-size: 9.5pt; margin-bottom: 6mm; }
.b { position: relative; margin: 0 0 3mm; }
.scene { font-weight: 700; text-transform: uppercase; margin-top: 6mm; }
.dialogue { margin-left: 22mm; margin-right: 18mm; }
.who { display: block; font-weight: 700; text-transform: uppercase; font-size: 10pt; }
.paren { color: #444; font-style: italic; }
.onscreen { text-align: center; font-style: italic; border: 0.3mm dashed #999; padding: 1mm; }
.marker { position: relative; height: 0; margin: 0; border-top: 0.3mm dashed #ccc; }
.marker span { position: absolute; left: -22mm; top: -2.5mm; font-size: 7pt; font-weight: 700; letter-spacing: 0.05em; padding: 0.4mm 1mm; border-radius: 1mm; }
.hook span { background: #dcfce7; color: #166534; }
.cliff span { background: #fee2e2; color: #991b1b; }
.beats { break-before: page; }
.beats table { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
.beats td, .beats th { border-bottom: 0.2mm solid #ccc; padding: 1.5mm; vertical-align: top; text-align: left; }
.wm { position: fixed; top: 45%; left: 0; right: 0; text-align: center; font-size: 48pt; color: rgba(0,0,0,0.06); transform: rotate(-30deg); }
`;

const esc = (s: string | number | null | undefined) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function scriptHtml(data: ExportData, fonts: { css: string; family: string }): string {
  const lang = languageConfig(data.series.language).bcp47;
  const range = data.episodes.length ? `Episodes ${data.episodes[0].number}–${data.episodes.at(-1)!.number}` : "No episodes";
  const date = new Date(data.exported_at).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
  const beats = data.include_beats
    ? `<section class="beats"><h2>Beat summary</h2><table><thead><tr><th>#</th><th>Hook</th><th>Escalation</th><th>Cliffhanger</th></tr></thead><tbody>${data.episodes
        .map((e) => `<tr><td>${e.number}</td><td>${esc(e.beat?.hook.text ?? "—")}</td><td>${esc(e.beat?.escalation ?? "—")}</td><td>${esc(e.beat?.cliffhanger.text ?? "—")}</td></tr>`)
        .join("")}</tbody></table></section>`
    : "";
  const episodes = data.episodes
    .map((e) => {
      const blocks = e.blocks
        .map((b) => {
          switch (b.type) {
            case "scene":
              return `<p class="b scene">${esc(b.text)}</p>`;
            case "action":
              return `<p class="b">${esc(b.text)}</p>`;
            case "dialogue":
              return `<p class="b dialogue"><span class="who">${esc(b.character)}</span>${b.parenthetical ? `<span class="paren">${esc(b.parenthetical)} </span>` : ""}${esc(b.text)}</p>`;
            case "onscreen_text":
              return `<p class="b onscreen">${esc(b.text)}</p>`;
            case "hook_marker":
              return `<div class="marker hook"><span>HOOK</span></div>`;
            case "cliffhanger_marker":
              return `<div class="marker cliff"><span>CLIFFHANGER</span></div>`;
          }
        })
        .join("\n");
      return `<section class="ep"><h2>Episode ${e.number}${e.title ? ` · ${esc(e.title)}` : ""}</h2><div class="meta">Est. ${Math.round(e.est_total_ms / 1000)} s · v${e.version_no} · ${esc(e.status.replace("_", " "))}</div>${blocks}</section>`;
    })
    .join("\n");
  return `<!DOCTYPE html><html lang="${esc(lang)}"><head><meta charset="utf-8"><title>${esc(data.series.title)}</title><style>${fonts.css}
body{font-family:${fonts.family};}
${CSS}</style></head><body>${data.watermark ? `<div class="wm">${esc(data.watermark)}</div>` : ""}<section class="title"><h1>${esc(data.series.title)}</h1><p>${esc(range)}</p><p>${esc(LANGUAGE_LABELS[data.series.language] ?? data.series.language)}</p><p>Written by: ${esc(data.credited_writers.join(", ") || "—")}</p><p>${esc(data.studio)}</p><p>${esc(date)}</p><p class="disclosure">${esc(data.ai_disclosure)}</p></section>${beats}${episodes}</body></html>`;
}
