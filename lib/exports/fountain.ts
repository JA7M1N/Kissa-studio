/**
 * Fountain export (https://fountain.io). Pure and client-safe.
 * - Scene headings that don't start with INT./EXT. are forced with a leading "."
 * - Latin character names are upper-cased; Indic names are forced with "@" (upper-casing
 *   means nothing in Devanagari/Tamil, so Fountain apps wouldn't see them as characters).
 * - On-screen text and markers become notes [[...]]. Output is NFC, LF line endings.
 */
import type { Block } from "../schemas/script";
import type { ExportData } from "./types";

const SCENE_RE = /^(INT|EXT|EST|INT\.?\/EXT|I\/E)[.\s]/i;
const hasLatinLetter = (s: string) => /[A-Za-z]/.test(s);
const isAllLatin = (s: string) => !/[^\u0000-\u024F\s.'’-]/.test(s);

export function fountainCharacter(name: string): string {
  const n = name.trim();
  if (isAllLatin(n) && hasLatinLetter(n)) return n.toUpperCase();
  return `@${n}`;
}

function parenthetical(p: string): string {
  const inner = p.trim().replace(/^[[(]\s*/, "").replace(/\s*[\])]$/, "");
  return `(${inner})`;
}

function escapeAction(text: string): string {
  // Force action when the line would otherwise parse as a heading, character or transition.
  const t = text.trim();
  if (SCENE_RE.test(t) || (isAllLatin(t) && hasLatinLetter(t) && t === t.toUpperCase()) || /TO:$/.test(t)) return `!${t}`;
  return t;
}

export function blockToFountain(b: Block): string {
  switch (b.type) {
    case "scene": {
      const t = b.text.trim();
      return SCENE_RE.test(t) ? t.toUpperCase() : `.${t}`;
    }
    case "action":
      return escapeAction(b.text);
    case "dialogue":
      return [fountainCharacter(b.character), b.parenthetical ? parenthetical(b.parenthetical) : null, b.text.trim()].filter(Boolean).join("\n");
    case "onscreen_text":
      return `[[ON SCREEN: ${b.text.trim()}]]`;
    case "hook_marker":
      return "[[HOOK ENDS]]";
    case "cliffhanger_marker":
      return "[[CLIFFHANGER]]";
  }
}

export function toFountain(data: Pick<ExportData, "series" | "credited_writers" | "ai_disclosure" | "exported_at" | "studio"> & { episodes: { number: number; title: string | null; blocks: Block[] }[] }): string {
  const title = [
    `Title: ${data.series.title}`,
    "Credit: Written by",
    `Author: ${data.credited_writers.join(", ") || "Unknown"}`,
    `Contact: ${data.studio}`,
    `Notes: ${data.ai_disclosure}`,
    `Draft date: ${data.exported_at.slice(0, 10)}`,
  ].join("\n");
  const parts = [title, ""];
  for (const ep of data.episodes) {
    parts.push(`# Episode ${ep.number}${ep.title ? `: ${ep.title}` : ""}`, "");
    for (const b of ep.blocks) parts.push(blockToFountain(b), "");
    parts.push("===", "");
  }
  return `${parts.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`.normalize("NFC");
}
