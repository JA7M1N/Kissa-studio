"use client";
/**
 * TipTap nodes for the SCRIPT CONTENT MODEL: scene, action, dialogue, onscreen_text and
 * the two markers. Speaker names and markers are drawn with CSS (see globals.css) so the
 * text the writer types is only the line itself.
 */
import { Extension, Node, mergeAttributes } from "@tiptap/core";
import type { Node as PMNodeType } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { nextBlockType, otherSpeaker } from "@/lib/script/convert";

const idAttr = {
  id: {
    default: null,
    parseHTML: (el: HTMLElement) => el.getAttribute("data-id"),
    renderHTML: (a: Record<string, unknown>) => (a.id ? { "data-id": a.id } : {}),
  },
};

function textNode(name: string, label: string) {
  return Node.create({
    name,
    group: "block",
    content: "text*",
    defining: true,
    addAttributes: () => idAttr,
    parseHTML: () => [{ tag: `div[data-type="${name}"]` }],
    renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-type": name, "data-label": label, class: `sb sb-${name}` }), 0],
  });
}

export const Scene = textNode("scene", "Scene");
export const Action = textNode("action", "Action");
export const OnscreenText = textNode("onscreen_text", "On screen");

export const Dialogue = Node.create({
  name: "dialogue",
  group: "block",
  content: "text*",
  defining: true,
  addAttributes: () => ({
    ...idAttr,
    character_id: { default: null, parseHTML: (el) => el.getAttribute("data-character-id"), renderHTML: (a) => (a.character_id ? { "data-character-id": a.character_id } : {}) },
    character: { default: "", parseHTML: (el) => el.getAttribute("data-character") ?? "", renderHTML: (a) => ({ "data-character": a.character || "SPEAKER?" }) },
    parenthetical: { default: null, parseHTML: (el) => el.getAttribute("data-parenthetical"), renderHTML: (a) => (a.parenthetical ? { "data-parenthetical": a.parenthetical } : {}) },
  }),
  parseHTML: () => [{ tag: 'div[data-type="dialogue"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-type": "dialogue", class: "sb sb-dialogue" }), 0],
});

function marker(name: string, label: string) {
  return Node.create({
    name,
    group: "block",
    atom: true,
    selectable: true,
    addAttributes: () => idAttr,
    parseHTML: () => [{ tag: `div[data-type="${name}"]` }],
    renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-type": name, "data-label": label, class: `sb-marker sb-${name}`, contenteditable: "false" })],
  });
}
export const HookMarker = marker("hook_marker", "HOOK ▲ first 3 seconds end here");
export const CliffhangerMarker = marker("cliffhanger_marker", "CLIFFHANGER ▼");

type Speaker = { character: string; character_id: string | null };

function topLevel(doc: PMNodeType) {
  const out: { type: string; character?: string; character_id?: string | null }[] = [];
  doc.forEach((n) => out.push({ type: n.type.name, character: n.attrs.character, character_id: n.attrs.character_id }));
  return out;
}

/** Tab cycles the block type; Enter at the end of a dialogue line starts the other speaker's line. */
export const ScriptKeys = Extension.create({
  name: "scriptKeys",
  addKeyboardShortcuts() {
    return {
      Tab: ({ editor }) => {
        const { $from } = editor.state.selection;
        if ($from.depth < 1) return false;
        const node = $from.node(1);
        if (node.isAtom) return true;
        const next = nextBlockType(node.type.name);
        const attrs: Record<string, unknown> = { id: node.attrs.id };
        if (next === "dialogue") {
          const blocks = topLevel(editor.state.doc);
          const idx = $from.index(0);
          let sp: Speaker | null = null;
          for (let i = idx - 1; i >= 0 && !sp; i--) if (blocks[i].type === "dialogue") sp = { character: blocks[i].character ?? "", character_id: blocks[i].character_id ?? null };
          Object.assign(attrs, sp ?? { character: "", character_id: null });
        }
        return editor.chain().setNode(next, attrs).run();
      },
      Enter: ({ editor }) => {
        const { state } = editor;
        const { $from, empty } = state.selection;
        if (!empty || $from.depth < 1) return false;
        const node = $from.node(1);
        if (node.type.name !== "dialogue" || $from.parentOffset !== node.content.size) return false;
        const idx = $from.index(0);
        const sp = otherSpeaker(topLevel(state.doc), idx) ?? { character: "", character_id: null };
        const pos = $from.after(1);
        const tr = state.tr.insert(pos, state.schema.nodes.dialogue.create({ id: null, ...sp }));
        tr.setSelection(TextSelection.create(tr.doc, pos + 1));
        editor.view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },
});
