/**
 * Editor JSON (TipTap / ProseMirror) <-> SCRIPT CONTENT MODEL. Client-safe and pure.
 * Text nodes are NFC-normalised on the way out; ZWJ/ZWNJ are kept.
 */
import type { Block } from "../schemas/script";
import { nfc as normalizeText } from "../text";

export const TEXT_BLOCK_TYPES = ["scene", "action", "dialogue", "onscreen_text"] as const;
export type TextBlockType = (typeof TEXT_BLOCK_TYPES)[number];
export const MARKER_TYPES = ["hook_marker", "cliffhanger_marker"] as const;

export interface PMText {
  type: "text";
  text: string;
  marks?: unknown[];
}
export interface PMNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: (PMNode | PMText)[];
}
export interface PMDoc {
  type: "doc";
  content: PMNode[];
}

function textOf(node: PMNode): string {
  return (node.content ?? []).map((c) => ("text" in c && typeof c.text === "string" ? c.text : "")).join("");
}

function textContent(text: string): PMText[] {
  return text ? [{ type: "text", text }] : [];
}

export function toEditorDoc(blocks: Block[]): PMDoc {
  return {
    type: "doc",
    content: blocks.map((b): PMNode => {
      switch (b.type) {
        case "dialogue":
          return {
            type: "dialogue",
            attrs: { id: b.id, character_id: b.character_id ?? null, character: b.character, parenthetical: b.parenthetical ?? null },
            content: textContent(b.text),
          };
        case "hook_marker":
        case "cliffhanger_marker":
          return { type: b.type, attrs: { id: b.id } };
        default:
          return { type: b.type, attrs: { id: b.id }, content: textContent(b.text) };
      }
    }),
  };
}

/**
 * Editor JSON -> blocks. Empty text blocks are dropped; missing or duplicate ids are
 * replaced with fresh ones; dialogue without a speaker falls back to "UNKNOWN".
 */
export function fromEditorDoc(doc: PMDoc): Block[] {
  const used = new Set<string>();
  let n = 0;
  const freshId = (want: unknown) => {
    let id = typeof want === "string" && want && !used.has(want) ? want : "";
    while (!id || used.has(id)) id = `e${Date.now().toString(36)}${(++n).toString(36)}`;
    used.add(id);
    return id;
  };
  const out: Block[] = [];
  for (const node of doc.content ?? []) {
    const a = node.attrs ?? {};
    if (node.type === "hook_marker" || node.type === "cliffhanger_marker") {
      out.push({ id: freshId(a.id), type: node.type });
      continue;
    }
    if (!(TEXT_BLOCK_TYPES as readonly string[]).includes(node.type)) continue;
    const text = normalizeText(textOf(node)).trim();
    if (!text) continue;
    if (node.type === "dialogue") {
      const parenthetical = typeof a.parenthetical === "string" && a.parenthetical.trim() ? normalizeText(a.parenthetical).trim() : null;
      out.push({
        id: freshId(a.id),
        type: "dialogue",
        character_id: typeof a.character_id === "string" && a.character_id ? a.character_id : null,
        character: typeof a.character === "string" && a.character.trim() ? normalizeText(a.character).trim() : "UNKNOWN",
        parenthetical,
        text,
      });
    } else {
      out.push({ id: freshId(a.id), type: node.type as Exclude<TextBlockType, "dialogue">, text });
    }
  }
  return out;
}

/** Next block type when Tab is pressed. */
export function nextBlockType(t: string): TextBlockType {
  const i = TEXT_BLOCK_TYPES.indexOf(t as TextBlockType);
  return TEXT_BLOCK_TYPES[(i + 1) % TEXT_BLOCK_TYPES.length];
}

/**
 * The speaker for a new dialogue line after `index`: the most recent other speaker in
 * the same scene, else the same speaker.
 */
export function otherSpeaker(blocks: { type: string; character?: string | null; character_id?: string | null }[], index: number) {
  const cur = blocks[index];
  if (!cur || cur.type !== "dialogue") return null;
  for (let i = index - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b.type === "scene") break;
    if (b.type === "dialogue" && b.character !== cur.character) return { character: b.character ?? "", character_id: b.character_id ?? null };
  }
  return { character: cur.character ?? "", character_id: cur.character_id ?? null };
}
