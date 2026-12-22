"use client";

import { useDeclaration } from "@/components/app/declaration-dialog";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Check, RefreshCw, Upload } from "lucide-react";
import { apiFetch, jobErrorMessage, pollJob } from "@/lib/client-api";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import type { DubLineLog, SourceRole } from "@/lib/schemas/dub";
import { ScriptText } from "@/components/app/script-text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";

type Qa = {
  episode: { id: string; number: number };
  job: {
    id: string;
    status: string;
    cost_paise: number;
    logs: { lines?: DubLineLog[]; warnings?: string[]; mode?: string; error?: string };
  } | null;
  urls: Record<string, string>;
  lines: { id: string; block_id: string; target_text: string | null; status: string }[];
  sources: Partial<
    Record<SourceRole, { id: string; filename?: string; duration_ms: number | null }>
  >;
};

const SLOTS: { role: SourceRole; label: string; accept: string }[] = [
  { role: "source_video", label: "Edited episode video", accept: "video/*" },
  { role: "mne", label: "Music & effects (M&E)", accept: "audio/*" },
  { role: "original_mix", label: "Original full mix (if no M&E)", accept: "audio/*" },
  {
    role: "source_timing",
    label: "Original dialogue SRT (timing)",
    accept: ".srt,application/x-subrip,text/plain",
  },
];
const FLAG_LABELS: Record<string, string> = {
  overflow: "Too long for its slot",
  sped_up: "Sped up > 1.1x",
  rephrased: "Shortened",
  no_slot: "No timing cue",
};

/** Dub QA: sources, player with subtitles, per-line flags and retakes, approve. */
export function DubQa(props: {
  slug: string;
  seriesId: string;
  language: string;
  localizationId: string;
  initial: Qa;
  canEdit: boolean;
  canApprove: boolean;
}) {
  const [qa, setQa] = useState(props.initial);
  const declaration = useDeclaration();
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [takes, setTakes] = useState<Record<string, number>>({});
  const base = `/api/w/${props.slug}/localizations/${props.localizationId}`;
  const ep = qa.episode;
  const reload = async () => setQa(await apiFetch<Qa>(`${base}/qa/${ep.id}`));

  async function uploadFile(role: SourceRole, file: File) {
    setBusy(role);
    try {
      const mime =
        file.type ||
        (file.name.endsWith(".srt") ? "application/x-subrip" : "application/octet-stream");
      const { asset_id, url } = await apiFetch<{ asset_id: string; url: string }>(
        `/api/w/${props.slug}/episodes/${ep.id}/media`,
        {
          method: "POST",
          body: JSON.stringify({ role, mime, bytes: file.size, filename: file.name }),
        },
      );
      const put = await fetch(url, {
        method: "PUT",
        body: file,
        headers: { "Content-Type": mime },
      });
      if (!put.ok) throw new Error(`Upload failed (${put.status})`);
      await apiFetch(`/api/w/${props.slug}/assets/${asset_id}/complete`, { method: "POST" });
      toast.success("Uploaded");
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(null);
    }
  }

  async function dub(extraTakes: Record<string, number> = takes) {
    if (!(await declaration.confirm())) return;
    try {
      const { job_ids } = await apiFetch<{ job_ids: string[] }>(`${base}/dub`, {
        method: "POST",
        body: JSON.stringify({ episode_ids: [ep.id], takes: extraTakes, declaration: true }),
      });
      setProgress(0);
      const done = await pollJob(job_ids[0], (j) => setProgress(j.progress ?? 0), {
        intervalMs: 2500,
      });
      if (done.state !== "completed") toast.error(jobErrorMessage(done));
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Dubbing failed");
    } finally {
      setProgress(null);
    }
  }

  async function retake(blockId: string, lineId: string, newText?: string) {
    try {
      if (newText !== undefined) {
        await apiFetch(`${base}/lines/${lineId}`, {
          method: "PATCH",
          body: JSON.stringify({ action: "edit", target_text: newText }),
        });
        await apiFetch(`${base}/lines/${lineId}`, {
          method: "PATCH",
          body: JSON.stringify({ action: "approve" }),
        });
      }
      const next = { ...takes, [blockId]: (takes[blockId] ?? 0) + (newText === undefined ? 1 : 0) };
      setTakes(next);
      setEditing(null);
      await dub(next);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't regenerate");
    }
  }

  async function approve() {
    try {
      await apiFetch(`${base}/qa/${ep.id}/approve`, { method: "POST" });
      toast.success("Episode dub approved");
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't approve");
    }
  }

  const logs = qa.job?.logs.lines ?? [];
  const lineFor = (blockId: string) => qa.lines.find((l) => l.block_id === blockId);
  const vtt = `${base}/qa/${ep.id}/vtt?v=${qa.job?.id ?? "none"}`;

  return (
    <div className="space-y-4">
      {declaration.dialog}
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild size="sm" variant="ghost">
          <Link href={`/w/${props.slug}/series/${props.seriesId}/localize/${props.language}`}>
            <ArrowLeft className="mr-1 size-4" /> Review
          </Link>
        </Button>
        <h1 className="text-lg font-semibold">
          Episode {ep.number} dub QA ({LANGUAGE_LABELS[props.language] ?? props.language})
        </h1>
        {qa.job && (
          <Badge
            variant={
              qa.job.status === "approved"
                ? "default"
                : qa.job.status === "failed"
                  ? "destructive"
                  : "secondary"
            }
          >
            {qa.job.status}
          </Badge>
        )}
        <div className="ml-auto flex gap-2">
          {props.canEdit && (
            <Button size="sm" disabled={progress !== null} onClick={() => dub()}>
              {progress !== null
                ? `Dubbing… ${Math.round(progress)}%`
                : qa.job
                  ? "Re-dub"
                  : "Dub this episode"}
            </Button>
          )}
          {props.canApprove && qa.job?.status === "done" && (
            <Button size="sm" variant="outline" onClick={approve}>
              <Check className="mr-1 size-4" /> Approve episode
            </Button>
          )}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Source media</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm md:grid-cols-2">
          {SLOTS.map((s) => (
            <label key={s.role} className="flex items-center gap-2">
              <Upload className="size-4" />
              <span className="w-56">{s.label}</span>
              {qa.sources[s.role] ? (
                <span className="text-muted-foreground truncate text-xs">
                  {qa.sources[s.role]!.filename}
                  {qa.sources[s.role]!.duration_ms
                    ? ` · ${(qa.sources[s.role]!.duration_ms! / 1000).toFixed(1)} s`
                    : ""}
                </span>
              ) : (
                <span className="text-muted-foreground text-xs">none</span>
              )}
              {props.canEdit && (
                <input
                  type="file"
                  className="w-40 text-xs"
                  accept={s.accept}
                  disabled={busy === s.role}
                  onChange={(e) => e.target.files?.[0] && uploadFile(s.role, e.target.files[0])}
                />
              )}
            </label>
          ))}
          <p className="text-muted-foreground text-xs md:col-span-2">
            Without a video the dub is script-first: lines are laid out one after another. With a
            video, upload the original dialogue SRT so each line keeps its slot.
          </p>
        </CardContent>
      </Card>

      {qa.job?.logs.error && (
        <p className="text-destructive text-sm">Last run failed: {qa.job.logs.error}</p>
      )}
      {qa.job?.logs.warnings?.map((w) => (
        <p key={w} className="text-sm text-amber-700">
          {w}
        </p>
      ))}

      {(qa.urls.video || qa.urls.mix) && (
        <div className="space-y-1">
          {qa.urls.video ? (
            <video
              controls
              className="mx-auto max-h-[70vh] rounded bg-black"
              src={qa.urls.video}
              crossOrigin="anonymous"
            >
              <track
                kind="subtitles"
                src={vtt}
                srcLang={props.language}
                label="Subtitles"
                default
              />
            </video>
          ) : (
            <audio controls className="w-full" src={qa.urls.mix} />
          )}
          <p className="text-muted-foreground text-xs">
            Vendor cost ₹{((qa.job?.cost_paise ?? 0) / 100).toFixed(2)} ·{" "}
            {qa.job?.logs.mode === "video" ? "video mode" : "script-first"}
          </p>
        </div>
      )}

      {logs.length > 0 && (
        <div className="divide-y rounded border text-sm">
          {logs.map((l) => {
            const line = lineFor(l.block_id);
            return (
              <div key={l.block_id} className="flex flex-wrap items-start gap-3 p-2">
                <span className="text-muted-foreground w-24 text-xs">
                  {(l.start_ms / 1000).toFixed(2)}–{(l.end_ms / 1000).toFixed(2)} s
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-muted-foreground text-xs">
                    {l.character} · ratio {l.ratio.toFixed(2)}
                    {l.tempo > 1 ? ` · tempo ${l.tempo.toFixed(2)}x` : ""}
                    {l.cached ? " · cached" : ""}
                  </div>
                  {editing === l.block_id ? (
                    <div className="space-y-1">
                      <Textarea
                        value={draft}
                        lang={props.language}
                        onChange={(e) => setDraft(e.target.value)}
                      />
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          onClick={() => line && retake(l.block_id, line.id, draft)}
                        >
                          Save and regenerate
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <ScriptText text={l.text} language={props.language} as="p" />
                  )}
                  <div className="mt-1 flex flex-wrap gap-1">
                    {l.flags.map((f) => (
                      <Badge key={f} variant={f === "overflow" ? "destructive" : "outline"}>
                        {FLAG_LABELS[f] ?? f}
                      </Badge>
                    ))}
                  </div>
                </div>
                {props.canEdit && line && editing !== l.block_id && (
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={progress !== null}
                      onClick={() => retake(l.block_id, line.id)}
                      title="Another take"
                    >
                      <RefreshCw className="size-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditing(l.block_id);
                        setDraft(line.target_text ?? l.text);
                      }}
                    >
                      Edit
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
