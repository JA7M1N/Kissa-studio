"use client";

import { useState } from "react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/client-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";

export interface CommentRow {
  id: string;
  block_id: string | null;
  quote: string | null;
  body: string;
  author_id: string | null;
  author_email: string | null;
  guest: { name: string; email: string } | null;
  parent_id: string | null;
  resolved_at: string | null;
  created_at: string;
}

/** Comment threads with replies, resolve and @mentions (picked from a list, sent as ids). */
export function CommentsPanel(props: {
  base: string;
  comments: CommentRow[];
  members: { user_id: string; label: string }[];
  canComment: boolean;
  draft: { block_id: string | null; quote: string } | null;
  onDraftDone: () => void;
  reload: () => Promise<void>;
  lang: string;
}) {
  const [body, setBody] = useState("");
  const [mentions, setMentions] = useState<string[]>([]);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const roots = props.comments.filter((c) => !c.parent_id && (showResolved || !c.resolved_at));
  const replies = (id: string) => props.comments.filter((c) => c.parent_id === id);
  const who = (c: CommentRow) => (c.guest ? `${c.guest.name} (client)` : (props.members.find((m) => m.user_id === c.author_id)?.label ?? c.author_email ?? "Someone"));

  async function send(extra: { block_id?: string | null; quote?: string | null; parent_id?: string | null }) {
    if (!body.trim()) return;
    try {
      await apiFetch(`${props.base}/comments`, { method: "POST", body: JSON.stringify({ body, mentions, ...extra }) });
      setBody("");
      setMentions([]);
      setReplyTo(null);
      props.onDraftDone();
      await props.reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not comment");
    }
  }

  async function resolve(c: CommentRow) {
    await apiFetch(`${props.base}/comments/${c.id}`, { method: "PATCH", body: JSON.stringify({ resolved: !c.resolved_at }) }).catch((e) => toast.error(e.message));
    await props.reload();
  }

  const composer = (extra: Parameters<typeof send>[0]) => (
    <div className="space-y-2">
      <Textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write a comment" className="script-text" lang={props.lang} />
      {props.members.length > 0 && (
        <div className="flex flex-wrap gap-1 text-xs">
          <span className="text-muted-foreground">Notify:</span>
          {props.members.map((m) => (
            <button
              key={m.user_id}
              type="button"
              className={`rounded border px-1.5 ${mentions.includes(m.user_id) ? "bg-primary text-primary-foreground" : ""}`}
              onClick={() => setMentions(mentions.includes(m.user_id) ? mentions.filter((x) => x !== m.user_id) : [...mentions, m.user_id])}
            >
              @{m.label}
            </button>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <Button size="sm" onClick={() => send(extra)} disabled={!body.trim()}>
          Post
        </Button>
        <Button size="sm" variant="ghost" onClick={() => (setReplyTo(null), props.onDraftDone(), setBody(""))}>
          Cancel
        </Button>
      </div>
    </div>
  );

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-sm">Comments</CardTitle>
        <button type="button" className="text-muted-foreground text-xs underline" onClick={() => setShowResolved(!showResolved)}>
          {showResolved ? "Hide resolved" : "Show resolved"}
        </button>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {props.draft && props.canComment && (
          <div className="space-y-1 rounded border p-2">
            {props.draft.quote && <p className="script-text text-muted-foreground border-l-2 pl-2 text-xs">{props.draft.quote}</p>}
            {composer({ block_id: props.draft.block_id, quote: props.draft.quote || null })}
          </div>
        )}
        {roots.length === 0 && !props.draft && <p className="text-muted-foreground">No comments yet. Select text and press Comment.</p>}
        {roots.map((c) => (
          <div key={c.id} className={`space-y-1 rounded border p-2 ${c.resolved_at ? "opacity-60" : ""}`}>
            {c.quote && (
              <button
                type="button"
                className="script-text text-muted-foreground block border-l-2 pl-2 text-left text-xs"
                onClick={() => c.block_id && document.querySelector(`[data-id="${CSS.escape(c.block_id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" })}
              >
                {c.quote}
              </button>
            )}
            <p className="script-text" lang={props.lang}>
              <b>{who(c)}</b> {c.body}
            </p>
            {replies(c.id).map((r) => (
              <p key={r.id} className="script-text ml-3 border-l pl-2" lang={props.lang}>
                <b>{who(r)}</b> {r.body}
              </p>
            ))}
            {props.canComment && (
              <div className="flex gap-2 text-xs">
                <button type="button" className="underline" onClick={() => setReplyTo(c.id)}>
                  Reply
                </button>
                <button type="button" className="underline" onClick={() => resolve(c)}>
                  {c.resolved_at ? "Reopen" : "Resolve"}
                </button>
              </div>
            )}
            {replyTo === c.id && composer({ parent_id: c.id })}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
