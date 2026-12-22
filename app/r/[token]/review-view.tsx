"use client";

import { useState } from "react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/client-api";
import type { ScriptContent } from "@/lib/schemas/script";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Pack = {
  series: { title: string; language: string };
  expires_at: string;
  episodes: { id: string; number: number; title: string | null; version_no: number; content: ScriptContent }[];
};

/** Public, read-only review of approved scripts with a viewer watermark and guest comments. */
export function ReviewView({ token, pack, lang }: { token: string; pack: Pack; lang: string }) {
  const [viewer, setViewer] = useState<{ name: string; email: string } | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [commenting, setCommenting] = useState<{ episode_id: string; block_id: string; quote: string } | null>(null);
  const [body, setBody] = useState("");

  if (!viewer) {
    return (
      <main className="mx-auto max-w-sm space-y-3 p-10">
        <h1 className="text-xl font-semibold">{pack.series.title}</h1>
        <p className="text-muted-foreground text-sm">Enter your name and email to open the scripts. They are shown with a watermark.</p>
        <Input placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} />
        <Input placeholder="you@company.com" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Button disabled={!name.trim() || !/^\S+@\S+\.\S+$/.test(email)} onClick={() => setViewer({ name: name.trim(), email: email.trim() })}>
          Open scripts
        </Button>
      </main>
    );
  }

  const stamp = `${viewer.email} · ${new Date().toLocaleDateString("en-IN")}`;
  async function send() {
    if (!commenting || !viewer) return;
    try {
      await apiFetch(`/api/review/${token}/comments`, { method: "POST", body: JSON.stringify({ ...viewer, ...commenting, body }) });
      toast.success("Comment sent to the studio");
      setCommenting(null);
      setBody("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send");
    }
  }

  return (
    <main className="mx-auto max-w-3xl space-y-8 p-6 select-none" onCopy={(e) => e.preventDefault()}>
      <div aria-hidden className="watermark">
        {Array.from({ length: 24 }, (_, i) => (
          <span key={i} className="p-6">{stamp}</span>
        ))}
      </div>
      <header>
        <h1 className="text-2xl font-semibold">{pack.series.title}</h1>
        <p className="text-muted-foreground text-sm">
          Read-only review · link expires {new Date(pack.expires_at).toLocaleDateString("en-IN")} · click a line to comment
        </p>
      </header>
      {pack.episodes.length === 0 && <p>No approved episodes yet.</p>}
      {pack.episodes.map((ep) => (
        <section key={ep.id} className="space-y-1" lang={lang}>
          <h2 className="text-lg font-semibold">
            Episode {ep.number}
            {ep.title ? ` · ${ep.title}` : ""}
          </h2>
          {ep.content.blocks.map((b) => {
            if (b.type === "hook_marker" || b.type === "cliffhanger_marker") return <p key={b.id} className="text-muted-foreground text-xs uppercase">— {b.type === "hook_marker" ? "hook" : "cliffhanger"} —</p>;
            const text = b.type === "dialogue" ? b.text : b.text;
            return (
              <button
                key={b.id}
                type="button"
                className={`script-text block w-full rounded px-2 py-0.5 text-left hover:bg-muted ${b.type === "scene" ? "mt-3 font-bold uppercase" : b.type === "dialogue" ? "pl-12" : ""}`}
                onClick={() => setCommenting({ episode_id: ep.id, block_id: b.id, quote: text.slice(0, 300) })}
              >
                {b.type === "dialogue" && <span className="text-primary block text-xs font-semibold uppercase">{b.character} {b.parenthetical ?? ""}</span>}
                {b.type === "onscreen_text" ? <i>{text}</i> : text}
              </button>
            );
          })}
          {commenting?.episode_id === ep.id && (
            <div className="space-y-2 rounded border p-3">
              <p className="script-text text-muted-foreground border-l-2 pl-2 text-xs">{commenting.quote}</p>
              <Textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="Your comment" />
              <div className="flex gap-2">
                <Button size="sm" disabled={!body.trim()} onClick={send}>Send</Button>
                <Button size="sm" variant="ghost" onClick={() => setCommenting(null)}>Cancel</Button>
              </div>
            </div>
          )}
        </section>
      ))}
    </main>
  );
}
