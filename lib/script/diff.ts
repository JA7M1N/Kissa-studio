/**
 * Indic-safe diffs (client-safe). diff-match-patch works on UTF-16 code units, which
 * would split Devanagari/Tamil clusters; we map each grapheme (or word) to a single
 * private code unit first, diff those, and map back.
 */
import DiffMatchPatch from "diff-match-patch";
import type { Block } from "../schemas/script";
import { graphemes } from "../text";

export type DiffOp = -1 | 0 | 1;
export interface DiffPart {
  op: DiffOp;
  text: string;
}

function encode(tokensA: string[], tokensB: string[]) {
  const dict = new Map<string, string>();
  const back = new Map<string, string>();
  const enc = (toks: string[]) =>
    toks
      .map((t) => {
        let c = dict.get(t);
        if (c === undefined) {
          // One BMP code unit per distinct token, skipping the surrogate range (~63k tokens).
          let code = 0x100 + dict.size;
          if (code >= 0xd800) code += 0x800;
          if (code > 0xffff) throw new Error("Too many distinct tokens to diff");
          c = String.fromCharCode(code);
          dict.set(t, c);
          back.set(c, t);
        }
        return c;
      })
      .join("");
  return { a: enc(tokensA), b: enc(tokensB), back };
}

function diffTokens(tokensA: string[], tokensB: string[]): DiffPart[] {
  const { a, b, back } = encode(tokensA, tokensB);
  const dmp = new DiffMatchPatch();
  dmp.Diff_Timeout = 2;
  const diffs = dmp.diff_main(a, b, false);
  dmp.diff_cleanupSemantic(diffs);
  return diffs.map(([op, s]) => ({ op: op as DiffOp, text: s.split("").map((ch) => back.get(ch) ?? "").join("") }));
}

/** Grapheme-level diff. */
export function graphemeDiff(a: string, b: string): DiffPart[] {
  return diffTokens(graphemes(a), graphemes(b));
}

/** Word-level diff for display (spaces and punctuation are their own tokens). */
export function wordDiff(a: string, b: string): DiffPart[] {
  const seg = new Intl.Segmenter("und", { granularity: "word" });
  const tok = (s: string) => [...seg.segment(s)].map((x) => x.segment);
  return diffTokens(tok(a), tok(b));
}

/** The text that counts for AI share: dialogue, action, scene and on-screen text. */
export function scriptText(blocks: Block[]): string {
  return blocks
    .map((b) => (b.type === "hook_marker" || b.type === "cliffhanger_marker" ? "" : b.text))
    .filter(Boolean)
    .join("\n");
}

/**
 * Share (0–100) of the current script's graphemes that are unchanged from the last
 * AI version. 100 = untouched AI draft, 0 = fully human.
 */
export function aiSharePct(aiBlocks: Block[] | null, currentBlocks: Block[]): number {
  if (!aiBlocks) return 0;
  const cur = scriptText(currentBlocks);
  const total = graphemes(cur).length;
  if (total === 0) return 0;
  let kept = 0;
  for (const p of graphemeDiff(scriptText(aiBlocks), cur)) if (p.op === 0) kept += graphemes(p.text).length;
  return Math.round((kept / total) * 100);
}

/** Pair blocks of two versions by id for a side-by-side view. */
export function pairBlocks(a: Block[], b: Block[]) {
  const text = (x?: Block) => (!x ? "" : x.type === "hook_marker" || x.type === "cliffhanger_marker" ? `— ${x.type.replace("_", " ")} —` : x.type === "dialogue" ? `${x.character}: ${x.text}` : x.text);
  const bIds = new Map(b.map((x) => [x.id, x]));
  const aIds = new Set(a.map((x) => x.id));
  const rows: { id: string; left: string; right: string; parts: DiffPart[] }[] = [];
  let j = 0;
  for (const x of a) {
    // emit blocks only in b that come before the next shared block
    while (j < b.length && !aIds.has(b[j].id)) {
      rows.push({ id: b[j].id, left: "", right: text(b[j]), parts: [{ op: 1, text: text(b[j]) }] });
      j++;
    }
    const y = bIds.get(x.id);
    if (y) {
      while (j < b.length && b[j].id !== x.id) j++;
      j++;
    }
    const l = text(x);
    const r = text(y);
    rows.push({ id: x.id, left: l, right: r, parts: y ? wordDiff(l, r) : [{ op: -1, text: l }] });
  }
  for (; j < b.length; j++) if (!aIds.has(b[j].id)) rows.push({ id: b[j].id, left: "", right: text(b[j]), parts: [{ op: 1, text: text(b[j]) }] });
  return rows;
}
