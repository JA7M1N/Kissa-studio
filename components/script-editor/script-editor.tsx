"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import type { JSONContent } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Text from "@tiptap/extension-text";
import { History } from "@tiptap/extension-history";
import { toast } from "sonner";
import { History as HistoryIcon, Languages, MessageSquare, Save, Sparkles } from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import type { Beat } from "@/lib/schemas/beats";
import type { Block } from "@/lib/schemas/script";
import { REWRITE_PRESETS, type RewritePreset } from "@/lib/schemas/editor";
import { fromEditorDoc, toEditorDoc, type PMDoc } from "@/lib/script/convert";
import { aiSharePct } from "@/lib/script/diff";
import { estimate } from "@/lib/script/length";
import { translitWord } from "@/lib/script/translit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Action, CliffhangerMarker, Dialogue, HookMarker, OnscreenText, Scene, ScriptKeys } from "./extensions";
import { CommentsPanel, type CommentRow } from "./comments-panel";
import { VersionsDrawer } from "./versions-drawer";
import { usePresence } from "./presence";
import { ScriptDoctor, type DoctorEval } from "./script-doctor";

export interface EditorProps {
  slug: string;
  seriesId: string;
  seriesTitle: string;
  episode: { id: string; number: number; title: string | null; status: string; current_version_id: string | null };
  language: string;
  bcp47: string;
  script: string;
  format: { min: number; max: number };
  cps: number;
  beat: Beat | null;
  characters: { id: string; name: string; name_native: string; archetype: string | null }[];
  glossary: { term_native: string; term_roman: string | null; kind: string }[];
  blocks: Block[];
  version: { id: string; version_no: number; ai_share_pct: number; source: string } | null;
  lastAiBlocks: Block[] | null;
  me: { userId: string; label: string };
  perms: { edit: boolean; comment: boolean; approve: boolean };
  members: { user_id: string; label: string }[];
  comments: CommentRow[];
  evaluation: DoctorEval | null;
  canRunDoctor: boolean;
}

const AUTOSAVE_MS = 10_000;
const HEARTBEAT_MS = 20_000;

function selectedBlockIds(editor: Editor): string[] {
  const { from, to } = editor.state.selection;
  const ids: string[] = [];
  editor.state.doc.nodesBetween(from, to, (node, _pos, parent) => {
    if (parent === editor.state.doc && node.attrs.id) ids.push(node.attrs.id as string);
    return false;
  });
  return ids;
}

/** Give every top-level node a unique id (split/paste can duplicate or drop them). */
function ensureIds(editor: Editor) {
  const seen = new Set<string>();
  const tr = editor.state.tr;
  let changed = false;
  editor.state.doc.forEach((node, pos) => {
    let id = node.attrs.id as string | null;
    if (!id || seen.has(id)) {
      id = `e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, id });
      changed = true;
    }
    seen.add(id);
  });
  if (changed) {
    tr.setMeta("addToHistory", false);
    editor.view.dispatch(tr);
  }
}

export function ScriptEditor(p: EditorProps) {
  const [status, setStatus] = useState(p.episode.status);
  const [version, setVersion] = useState(p.version);
  const [blocks, setBlocks] = useState<Block[]>(p.blocks);
  const [dirty, setDirty] = useState(false);
  const [translit, setTranslit] = useState(false);
  const [lockedBy, setLockedBy] = useState<string | null>(null);
  const [haveLock, setHaveLock] = useState(false);
  const [picker, setPicker] = useState(false);
  const [suggestion, setSuggestion] = useState<{ ids: string[]; blocks: Block[]; label: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [custom, setCustom] = useState<string | null>(null);
  const [comments, setComments] = useState<CommentRow[]>(p.comments);
  const [commentDraft, setCommentDraft] = useState<{ block_id: string | null; quote: string } | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [restorable, setRestorable] = useState<Block[] | null>(null);
  const translitRef = useRef(translit);
  translitRef.current = translit;
  const draftKey = `kissa:draft:${p.episode.id}`;
  const readOnlyStatus = status === "approved" || status === "locked";
  const editable = p.perms.edit && !readOnlyStatus && haveLock;
  const base = `/api/w/${p.slug}/episodes/${p.episode.id}`;
  const presence = usePresence(p.episode.id, p.me, haveLock);

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [Document.extend({ content: "block+" }), Text, History, Scene, Action, Dialogue, OnscreenText, HookMarker, CliffhangerMarker, ScriptKeys],
    content: toEditorDoc(p.blocks) as JSONContent,
    editable: false,
    editorProps: {
      attributes: { lang: p.bcp47, class: "script-text", spellcheck: "false" },
      handleTextInput(view, from, _to, text) {
        if (text === "@") {
          setPicker(true);
          return true;
        }
        if (translitRef.current && /[\s.,!?;:]/.test(text)) {
          const $from = view.state.doc.resolve(from);
          const before = $from.parent.textBetween(0, $from.parentOffset);
          const m = before.match(/[A-Za-z]+$/);
          if (m) {
            const start = from - m[0].length;
            view.dispatch(view.state.tr.insertText(translitWord(m[0]) + text, start, from));
            return true;
          }
        }
        return false;
      },
    },
    onUpdate: ({ editor }) => {
      ensureIds(editor);
      setBlocks(fromEditorDoc(editor.getJSON() as PMDoc));
      setDirty(true);
    },
  });

  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);

  // Soft lock with heartbeat; released on leave.
  const acquire = useCallback(
    async (takeover = false) => {
      if (!p.perms.edit || readOnlyStatus) return;
      const res = await fetch(`${base}/lock`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ takeover }) });
      if (res.ok) {
        setHaveLock(true);
        setLockedBy(null);
      } else if (res.status === 409) {
        setHaveLock(false);
        const s = await apiFetch<{ holder: string | null }>(`${base}/lock`).catch(() => ({ holder: null }));
        setLockedBy(s.holder);
      }
    },
    [base, p.perms.edit, readOnlyStatus],
  );
  useEffect(() => {
    void acquire();
    const t = setInterval(() => void acquire(), HEARTBEAT_MS);
    const release = () => void fetch(`${base}/lock`, { method: "DELETE", keepalive: true });
    window.addEventListener("pagehide", release);
    return () => {
      clearInterval(t);
      window.removeEventListener("pagehide", release);
      release();
    };
  }, [acquire, base]);

  // Local autosave every 10 s; offer to restore an unsaved draft on open.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (raw) {
        const d = JSON.parse(raw) as { base: string | null; blocks: Block[] };
        if (d.base === (p.version?.id ?? null) && JSON.stringify(d.blocks) !== JSON.stringify(p.blocks)) setRestorable(d.blocks);
      }
    } catch {
      /* ignore */
    }
  }, [draftKey, p.version?.id, p.blocks]);
  const latest = useRef({ blocks, dirty, version });
  latest.current = { blocks, dirty, version };
  useEffect(() => {
    const t = setInterval(() => {
      if (!latest.current.dirty) return;
      localStorage.setItem(draftKey, JSON.stringify({ base: latest.current.version?.id ?? null, blocks: latest.current.blocks, at: Date.now() }));
    }, AUTOSAVE_MS);
    return () => clearInterval(t);
  }, [draftKey]);

  const est = useMemo(() => estimate(blocks, p.cps).total, [blocks, p.cps]);
  const aiShare = useMemo(() => aiSharePct(p.lastAiBlocks, blocks), [p.lastAiBlocks, blocks]);
  const hasHook = blocks.some((b) => b.type === "hook_marker");
  const hasCliff = blocks.some((b) => b.type === "cliffhanger_marker");
  const secs = Math.round(est / 1000);
  const barMax = p.format.max * 1.3;

  function setDoc(next: Block[]) {
    editor?.commands.setContent(toEditorDoc(next) as JSONContent, { emitUpdate: true });
  }

  async function save(force = false) {
    setBusy(true);
    try {
      const { version: v } = await apiFetch<{ version: { id: string; version_no: number; ai_share_pct: number; source: string } }>(`${base}/versions`, {
        method: "POST",
        body: JSON.stringify({ blocks, label: label || undefined, base_version_id: version?.id ?? null, force }),
      });
      setVersion(v);
      setDirty(false);
      setSaveOpen(false);
      setLabel("");
      localStorage.removeItem(draftKey);
      if (status === "planned" || status === "drafting") setStatus("draft");
      toast.success(`Saved v${v.version_no} · AI share ${v.ai_share_pct}%`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Save failed";
      if (msg.includes("newer version") && window.confirm(`${msg}\n\nSave anyway as a new version?`)) return save(true);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  async function rewrite(preset?: RewritePreset, instruction?: string) {
    if (!editor) return;
    const ids = selectedBlockIds(editor);
    if (!ids.length) return toast.error("Select some lines first");
    setBusy(true);
    try {
      const r = await apiFetch<{ suggestion: Block[]; instruction: string }>(`${base}/rewrite`, {
        method: "POST",
        body: JSON.stringify({ block_ids: ids, preset, instruction, blocks }),
      });
      setSuggestion({ ids, blocks: r.suggestion, label: preset ? preset : "Custom" });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Rewrite failed");
    } finally {
      setBusy(false);
    }
  }

  function acceptSuggestion() {
    if (!suggestion) return;
    const first = blocks.findIndex((b) => suggestion.ids.includes(b.id));
    const kept = blocks.filter((b) => !suggestion.ids.includes(b.id));
    const at = blocks.slice(0, first).filter((b) => !suggestion.ids.includes(b.id)).length;
    setDoc([...kept.slice(0, at), ...suggestion.blocks, ...kept.slice(at)]);
    setSuggestion(null);
  }

  function pickCharacter(c: { id: string; name: string }) {
    setPicker(false);
    if (!editor) return;
    const { $from } = editor.state.selection;
    if ($from.depth < 1) return;
    const node = $from.node(1);
    editor.chain().focus().setNode("dialogue", { id: node.attrs.id, character_id: c.id, character: c.name, parenthetical: node.attrs.parenthetical ?? null }).run();
  }

  async function workflow(action: "submit" | "approve" | "request_changes" | "reopen") {
    let comment: string | undefined;
    if (action === "request_changes") {
      comment = window.prompt("What needs to change?") ?? undefined;
      if (!comment) return;
    }
    if (action === "approve" && dirty) return toast.error("Save a version before approving");
    try {
      const r = await apiFetch<{ status: string }>(`${base}/workflow`, { method: "POST", body: JSON.stringify({ action, comment, version_id: action === "approve" ? version?.id : undefined }) });
      setStatus(r.status);
      toast.success({ submit: "Submitted for review", approve: "Approved", request_changes: "Sent back with changes", reopen: "Reopened for editing" }[action]);
      if (action === "request_changes") await reloadComments();
      if (action === "reopen") await acquire();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update status");
    }
  }

  async function loadVersion(versionId: string) {
    const { version: v } = await apiFetch<{ version: { id: string; version_no: number; ai_share_pct: number; source: string; content: { blocks: Block[] } } }>(`${base}/versions/${versionId}`);
    editor?.commands.setContent(toEditorDoc(v.content.blocks) as JSONContent, { emitUpdate: false });
    setBlocks(v.content.blocks);
    setVersion({ id: v.id, version_no: v.version_no, ai_share_pct: v.ai_share_pct, source: v.source });
    setDirty(false);
  }

  const reloadComments = useCallback(async () => setComments((await apiFetch<{ comments: CommentRow[] }>(`${base}/comments`)).comments), [base]);

  function startComment() {
    if (!editor) return;
    const { from, to } = editor.state.selection;
    const ids = selectedBlockIds(editor);
    setCommentDraft({ block_id: ids[0] ?? null, quote: editor.state.doc.textBetween(from, to, " ").slice(0, 500) });
  }

  // highlight blocks that have open comments
  useEffect(() => {
    const root = document.querySelector(".script-editor");
    if (!root) return;
    root.querySelectorAll(".has-comment").forEach((el) => el.classList.remove("has-comment"));
    for (const c of comments) if (c.block_id && !c.resolved_at) root.querySelector(`[data-id="${CSS.escape(c.block_id)}"]`)?.classList.add("has-comment");
  }, [comments, blocks]);

  const statusTone: Record<string, string> = { draft: "bg-amber-100 text-amber-800", in_review: "bg-purple-100 text-purple-800", approved: "bg-green-100 text-green-800" };
  const holderLabel = lockedBy ? (p.members.find((m) => m.user_id === lockedBy)?.label ?? "Someone") : null;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="mr-2 text-xl font-semibold">
            {p.seriesTitle} · Ep {p.episode.number}
            {p.episode.title ? <span className="script-text text-muted-foreground font-normal"> · {p.episode.title}</span> : null}
          </h1>
          <span className={`rounded px-2 py-0.5 text-xs ${statusTone[status] ?? "bg-muted"}`}>{status.replace("_", " ")}</span>
          {version && (
            <Badge variant="outline">
              v{version.version_no}
              {dirty ? " · unsaved" : ""}
            </Badge>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {presence.length > 0 && <span className="text-muted-foreground text-xs">Also here: {presence.map((x) => x.label).join(", ")}</span>}
            {p.perms.edit && !readOnlyStatus && (
              <>
                {(p.script === "Deva" || p.language === "hi") && (
                  <Button size="sm" variant={translit ? "default" : "outline"} onClick={() => setTranslit(!translit)} title="Type Roman, get Devanagari (off by default; your OS keyboard works too)">
                    <Languages /> {translit ? "Translit on" : "Translit"}
                  </Button>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="outline" disabled={!editable || busy}>
                      <Sparkles /> AI on selection
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    {(Object.keys(REWRITE_PRESETS) as RewritePreset[]).map((k) => (
                      <DropdownMenuItem key={k} onSelect={() => rewrite(k)}>
                        {{ punchier: "Make punchier", colloquial: "More colloquial", shorter: "Shorter", cliffhanger: "Stronger cliffhanger" }[k]}
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => setCustom("")}>Custom instruction…</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button size="sm" disabled={!editable || busy || !dirty} onClick={() => setSaveOpen(true)}>
                  <Save /> Save version
                </Button>
              </>
            )}
            {p.perms.comment && (
              <Button size="sm" variant="outline" onClick={startComment}>
                <MessageSquare /> Comment
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setVersionsOpen(true)}>
              <HistoryIcon /> Versions
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {status === "draft" && p.perms.edit && <Button size="sm" variant="secondary" onClick={() => workflow("submit")} disabled={dirty || !version}>Submit for review</Button>}
          {p.perms.approve && (status === "in_review" || status === "draft") && (
            <Button size="sm" variant="secondary" onClick={() => workflow("approve")} disabled={!version}>
              Approve
            </Button>
          )}
          {p.perms.approve && status === "in_review" && <Button size="sm" variant="secondary" onClick={() => workflow("request_changes")}>Request changes</Button>}
          {p.perms.approve && status === "approved" && <Button size="sm" variant="secondary" onClick={() => workflow("reopen")}>Reopen</Button>}
        </div>

        {readOnlyStatus && <p className="rounded border bg-green-50 p-2 text-sm text-green-900">Approved and read-only{p.perms.approve ? ". Reopen to edit." : "."}</p>}
        {!readOnlyStatus && p.perms.edit && lockedBy && (
          <p className="flex items-center gap-2 rounded border bg-amber-50 p-2 text-sm text-amber-900">
            {holderLabel} is editing this episode. You can read and comment.
            <Button size="sm" variant="outline" onClick={() => acquire(true)}>
              Take over editing
            </Button>
          </p>
        )}
        {restorable && (
          <p className="flex items-center gap-2 rounded border bg-blue-50 p-2 text-sm text-blue-900">
            You have unsaved changes from earlier on this device.
            <Button size="sm" variant="outline" onClick={() => (setDoc(restorable), setRestorable(null))}>Restore them</Button>
            <Button size="sm" variant="ghost" onClick={() => (localStorage.removeItem(draftKey), setRestorable(null))}>Discard</Button>
          </p>
        )}

        {suggestion && (
          <Card className="border-primary">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">AI suggestion ({suggestion.label})</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="script-text space-y-1 text-sm" lang={p.bcp47}>
                {suggestion.blocks.map((b) => (
                  <p key={b.id}>{b.type === "dialogue" ? <><b>{b.character}:</b> {b.text}</> : "text" in b ? b.text : `— ${b.type} —`}</p>
                ))}
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={acceptSuggestion}>Accept</Button>
                <Button size="sm" variant="outline" onClick={() => setSuggestion(null)}>Reject</Button>
              </div>
            </CardContent>
          </Card>
        )}

        <div className="script-editor rounded-md border bg-background px-4">
          <EditorContent editor={editor} />
        </div>
        {editable && <p className="text-muted-foreground text-xs">Tab changes block type · Enter after a line starts the other speaker · @ picks a character</p>}
      </div>

      <aside className="space-y-4">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Length</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="relative h-3 rounded bg-muted">
              <div className="absolute h-3 rounded bg-green-200" style={{ left: `${(p.format.min / barMax) * 100}%`, width: `${((p.format.max - p.format.min) / barMax) * 100}%` }} />
              <div className="absolute top-[-2px] h-4 w-1 rounded bg-foreground" style={{ left: `${Math.min(100, (secs / barMax) * 100)}%` }} />
            </div>
            <p className="tabular-nums">{secs} s estimated · target {p.format.min}–{p.format.max} s</p>
            <p className={hasHook ? "text-green-700" : "text-red-700"}>{hasHook ? "✓" : "✗"} Hook marker</p>
            <p className={hasCliff ? "text-green-700" : "text-red-700"}>{hasCliff ? "✓" : "✗"} Cliffhanger marker</p>
            <p className="text-muted-foreground">AI share now: {aiShare}%</p>
          </CardContent>
        </Card>
        {p.beat && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Beat</CardTitle></CardHeader>
            <CardContent className="script-text space-y-1 text-sm" lang={p.bcp47}>
              <p><b>Hook ({p.beat.hook.type}):</b> {p.beat.hook.text}</p>
              <p><b>Escalation:</b> {p.beat.escalation}</p>
              <p><b>Cliffhanger ({p.beat.cliffhanger.type}):</b> {p.beat.cliffhanger.text}</p>
            </CardContent>
          </Card>
        )}
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Characters</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap gap-1">
            {p.characters.map((c) => (
              <Badge key={c.id} variant="secondary" className="script-text cursor-pointer" onClick={() => editable && pickCharacter(c)} title={c.archetype ?? undefined}>
                {c.name}
                {c.name_native && c.name_native !== c.name ? ` · ${c.name_native}` : ""}
              </Badge>
            ))}
          </CardContent>
        </Card>
        {p.glossary.length > 0 && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Glossary</CardTitle></CardHeader>
            <CardContent className="script-text space-y-0.5 text-sm">
              {p.glossary.map((g) => (
                <p key={g.term_native}>{g.term_native}{g.term_roman ? <span className="text-muted-foreground"> · {g.term_roman}</span> : null}</p>
              ))}
            </CardContent>
          </Card>
        )}
        <ScriptDoctor
          base={base}
          initial={p.evaluation}
          canRun={p.canRunDoctor}
          canApply={editable}
          dirty={dirty}
          blocks={blocks}
          lang={p.bcp47}
          onVersion={loadVersion}
        />
        <CommentsPanel
          base={base}
          comments={comments}
          members={p.members}
          canComment={p.perms.comment}
          draft={commentDraft}
          onDraftDone={() => setCommentDraft(null)}
          reload={reloadComments}
          lang={p.bcp47}
        />
      </aside>

      <Dialog open={picker} onOpenChange={setPicker}>
        <DialogContent>
          <DialogHeader><DialogTitle>Who speaks?</DialogTitle></DialogHeader>
          <div className="flex flex-wrap gap-2">
            {p.characters.map((c) => (
              <Button key={c.id} variant="outline" className="script-text" onClick={() => pickCharacter(c)}>{c.name}</Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Save version</DialogTitle></DialogHeader>
          <Input placeholder="Milestone label (optional), e.g. Table read" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} />
          <DialogFooter><Button disabled={busy} onClick={() => save()}>Save</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={custom !== null} onOpenChange={(o) => !o && setCustom(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Rewrite the selection</DialogTitle></DialogHeader>
          <Textarea placeholder="e.g. Make Meera angrier and add a slap" value={custom ?? ""} onChange={(e) => setCustom(e.target.value)} />
          <DialogFooter>
            <Button disabled={busy || (custom ?? "").trim().length < 3} onClick={() => { const c = custom; setCustom(null); void rewrite(undefined, c ?? ""); }}>Suggest</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <VersionsDrawer
        open={versionsOpen}
        onOpenChange={setVersionsOpen}
        base={base}
        currentBlocks={blocks}
        canEdit={p.perms.edit && !readOnlyStatus}
        lang={p.bcp47}
        onRestored={(v, b) => {
          setVersion(v);
          editor?.commands.setContent(toEditorDoc(b) as JSONContent, { emitUpdate: false });
          setBlocks(b);
          setDirty(false);
        }}
      />
    </div>
  );
}
