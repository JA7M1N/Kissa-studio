/**
 * Split screenplay text into style samples (client-safe, pure).
 * Scenes are split on headings (INT./EXT., दृश्य, सीन, Scene, numbered lines). Inside a scene,
 * paragraphs (a character cue plus its dialogue, or an action block) are atomic units; chunks of
 * 300–800 graphemes are packed from whole units, so a dialogue line is never cut. Oversized
 * paragraphs are split on line boundaries, and only a single line longer than the maximum is
 * split at sentence ends.
 */
import { graphemeCount, nfc } from "../text";

export const CHUNK_MIN = 300;
export const CHUNK_MAX = 800;
/** Chunks shorter than this carry too little style to be worth embedding. */
export const CHUNK_DROP_BELOW = 60;

const SCENE_HEADING =
  /^\s*(?:\.(?=[^.])|(?:INT|EXT|EST|INT\.?\/EXT|I\/E)[.\s]|(?:दृश्य|सीन|scene)(?=[\s.:\-–\d०-९]|$)|(?:\d+|[०-९]+)\s*[.)]\s+\S)/iu;

export function isSceneHeading(line: string): boolean {
  return SCENE_HEADING.test(line);
}

export function splitScenes(text: string): string[] {
  const lines = nfc(text).replace(/\r\n?/g, "\n").split("\n");
  const scenes: string[][] = [[]];
  for (const line of lines) {
    if (isSceneHeading(line) && scenes.at(-1)!.some((l) => l.trim())) scenes.push([]);
    scenes.at(-1)!.push(line);
  }
  return scenes.map((s) => s.join("\n").trim()).filter(Boolean);
}

const len = (s: string) => graphemeCount(s);

function splitLongLine(line: string): string[] {
  const parts = line.match(/[^।॥.!?]+[।॥.!?]*\s*/gu) ?? [line];
  const out: string[] = [];
  let cur = "";
  for (const p of parts) {
    if (cur && len(cur + p) > CHUNK_MAX) {
      out.push(cur.trim());
      cur = "";
    }
    cur += p;
  }
  if (cur.trim()) out.push(cur.trim());
  // A single "sentence" longer than the max (no punctuation): hard split on spaces.
  return out.flatMap((s) => {
    if (len(s) <= CHUNK_MAX) return [s];
    const words = s.split(/\s+/);
    const res: string[] = [];
    let c = "";
    for (const w of words) {
      if (c && len(`${c} ${w}`) > CHUNK_MAX) {
        res.push(c);
        c = w;
      } else c = c ? `${c} ${w}` : w;
    }
    if (c) res.push(c);
    return res;
  });
}

/** Atomic units of a scene: paragraphs, or their lines if the paragraph is too long. */
function units(scene: string): string[] {
  const paras = scene.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return paras.flatMap((p) => {
    if (len(p) <= CHUNK_MAX) return [p];
    // Keep a character cue with its first dialogue line.
    const lines = p.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
    const merged: string[] = [];
    for (const l of lines) {
      const prev = merged.at(-1);
      if (prev !== undefined && isCue(prev) && len(`${prev}\n${l}`) <= CHUNK_MAX) merged[merged.length - 1] = `${prev}\n${l}`;
      else merged.push(l);
    }
    return merged.flatMap((l) => (len(l) <= CHUNK_MAX ? [l] : splitLongLine(l)));
  });
}

/** A character cue: short line, upper-case Latin or ending with ':'. */
function isCue(line: string): boolean {
  const t = line.trim();
  if (len(t) > 40) return false;
  return t.endsWith(":") || (/^[A-Z][A-Z .'()-]+$/.test(t) && t === t.toUpperCase());
}

export function chunkScene(scene: string): string[] {
  const chunks: string[] = [];
  let cur = "";
  for (const u of units(scene)) {
    const next = cur ? `${cur}\n\n${u}` : u;
    if (cur && len(next) > CHUNK_MAX) {
      chunks.push(cur);
      cur = u;
    } else {
      cur = next;
    }
  }
  if (cur) {
    const last = chunks.at(-1);
    if (last !== undefined && len(cur) < CHUNK_MIN && len(`${last}\n\n${cur}`) <= CHUNK_MAX) {
      chunks[chunks.length - 1] = `${last}\n\n${cur}`;
    } else chunks.push(cur);
  }
  // A scene too small to carry style on its own is dropped; short tails of larger scenes stay.
  return chunks.length === 1 && len(chunks[0]) < CHUNK_DROP_BELOW ? [] : chunks;
}

export function chunkScript(text: string): string[] {
  return splitScenes(text).flatMap(chunkScene);
}

/** Strip Fountain markup (title page, boneyard, notes, sections, synopses, forced markers). */
export function fountainToText(src: string): string {
  let s = nfc(src).replace(/\r\n?/g, "\n");
  s = s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\[\[[\s\S]*?\]\]/g, "");
  const lines = s.split("\n");
  // Title page: leading "Key: value" lines up to the first blank line.
  let i = 0;
  if (/^[A-Za-z ]+:/.test(lines[0] ?? "")) {
    while (i < lines.length && lines[i].trim() !== "") i++;
  }
  return lines
    .slice(i)
    .filter((l) => !/^\s*(#|=(?!=))/.test(l))
    .map((l) => l.replace(/^\s*[@!>~](?=\S)/, "").replace(/<\s*$/, "").replace(/^={3,}\s*$/, ""))
    .join("\n")
    .trim();
}

export function truncateGraphemes(s: string, max: number): string {
  if (len(s) <= max) return s;
  const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
  let out = "";
  let n = 0;
  for (const g of seg.segment(s)) {
    if (n >= max - 1) break;
    out += g.segment;
    n++;
  }
  return `${out}…`;
}
