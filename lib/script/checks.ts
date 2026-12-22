/** Script post-processing checks (client-safe, pure). */
import { scriptCounts, type ScriptCode } from "../text";
import type { Block, DraftBlock } from "../schemas/script";

/** With `allowLatin`, English words may make up this share of dialogue letters. */
export const LATIN_ALLOWANCE = 0.4;

/**
 * Share (0–1) of dialogue letters not in the expected script. With `allowLatin` (English
 * words inside Hinglish-Devanagari or Indic dialogue) Latin letters are tolerated up to
 * LATIN_ALLOWANCE of the total, so a fully Romanised Tamil draft is still caught.
 */
export function wrongScriptShare(blocks: { type: string; text?: string }[], expected: Exclude<ScriptCode, "Mixed">, allowLatin: boolean): number {
  let total = 0;
  let other = 0;
  let latin = 0;
  for (const b of blocks) {
    if (b.type !== "dialogue") continue;
    for (const [sc, n] of Object.entries(scriptCounts(b.text ?? ""))) {
      total += n;
      if (sc === expected) continue;
      if (sc === "Latn") latin += n;
      else other += n;
    }
  }
  if (total === 0) return 0;
  const wrong = other + (allowLatin ? Math.max(0, latin - LATIN_ALLOWANCE * total) : latin);
  return wrong / total;
}

/**
 * Assign stable ids, map character names to ids, and make sure there is exactly one
 * hook marker (after the opening blocks) and one cliffhanger marker (before the last block).
 */
export function normaliseBlocks(
  raw: DraftBlock[],
  characters: { id: string; name_roman: string; name_native: string }[],
): { blocks: Block[]; autoMarkers: string[] } {
  const ids = new Set(characters.map((c) => c.id));
  const byName = new Map<string, string>();
  for (const c of characters) {
    byName.set(c.name_roman.trim().toLowerCase(), c.id);
    byName.set(c.name_native.trim(), c.id);
    byName.set(c.name_roman.split(" ")[0].toLowerCase(), c.id);
  }
  let blocks = raw.map((b) => {
    if (b.type !== "dialogue") return b;
    const cid = b.character_id && ids.has(b.character_id) ? b.character_id : (byName.get(b.character.trim().toLowerCase()) ?? byName.get(b.character.trim()) ?? null);
    return { ...b, character_id: cid };
  });
  const autoMarkers: string[] = [];
  const hooks = blocks.filter((b) => b.type === "hook_marker").length;
  const cliffs = blocks.filter((b) => b.type === "cliffhanger_marker").length;
  if (hooks !== 1) {
    blocks = blocks.filter((b) => b.type !== "hook_marker");
    // after the first two content blocks (scene headings don't count)
    let seen = 0;
    let at = blocks.length;
    for (let i = 0; i < blocks.length; i++) {
      if (blocks[i].type !== "scene" && blocks[i].type !== "cliffhanger_marker") seen++;
      if (seen === 2) {
        at = i + 1;
        break;
      }
    }
    blocks.splice(at, 0, { type: "hook_marker" });
    autoMarkers.push("hook_marker");
  }
  if (cliffs !== 1) {
    blocks = blocks.filter((b) => b.type !== "cliffhanger_marker");
    blocks.splice(Math.max(0, blocks.length - 1), 0, { type: "cliffhanger_marker" });
    autoMarkers.push("cliffhanger_marker");
  }
  const used = new Set<string>();
  let n = 0;
  const withIds = blocks.map((b) => {
    let id = b.id && !used.has(b.id) ? b.id : "";
    while (!id || used.has(id)) id = `b${++n}`;
    used.add(id);
    return { ...b, id } as Block;
  });
  return { blocks: withIds, autoMarkers };
}

/** Plain text of a script for search and exports. */
export function plainText(blocks: Block[]): string {
  return blocks
    .map((b) => {
      switch (b.type) {
        case "scene":
          return b.text.toUpperCase();
        case "action":
          return b.text;
        case "dialogue":
          return `${b.character}${b.parenthetical ? ` ${b.parenthetical}` : ""}: ${b.text}`;
        case "onscreen_text":
          return `[ON SCREEN] ${b.text}`;
        default:
          return "";
      }
    })
    .filter(Boolean)
    .join("\n");
}

/**
 * Merge a register pass: take only dialogue text, by block id, and only when the total
 * dialogue length stays within ±10%. Returns null when the pass must be rejected.
 */
export function mergeRegisterPass(original: Block[], pass: DraftBlock[], countGraphemes: (s: string) => number): Block[] | null {
  const byId = new Map(pass.filter((b) => b.type === "dialogue" && b.id).map((b) => [b.id!, b as { text: string }]));
  let before = 0;
  let after = 0;
  const merged = original.map((b) => {
    if (b.type !== "dialogue") return b;
    const p = byId.get(b.id);
    before += countGraphemes(b.text);
    const text = p?.text?.trim() ? p.text : b.text;
    after += countGraphemes(text);
    return { ...b, text };
  });
  if (before === 0) return original;
  if (Math.abs(after - before) / before > 0.1) return null;
  return merged;
}
