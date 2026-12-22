"use client";

import { useDeclaration } from "@/components/app/declaration-dialog";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Check, Subtitles } from "lucide-react";
import { apiFetch, jobErrorMessage, pollJob } from "@/lib/client-api";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import { ScriptText } from "@/components/app/script-text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";

type Line = {
  id: string;
  episode_id: string;
  episode_number: number;
  block_id: string;
  character: string | null;
  source_text: string;
  target_text: string | null;
  status: "draft" | "approved" | "edited" | "flagged";
  flags: string[];
  notes: string | null;
};

const FLAG_LABELS: Record<string, string> = {
  length_over: "Too long for dubbing",
  glossary_missing: "Glossary term missing",
  wrong_script: "Wrong script",
  empty: "Empty",
};

type SrtError = { cue: number; kind: string; message: string };

/** Translation review: source | target, flagged first, J/K move, A approve, E edit. */
export function ReviewDesk(props: {
  slug: string;
  seriesId: string;
  title: string;
  sourceLanguage: string;
  localization: { id: string; target_language: string; status: string };
  initial: Line[];
  canEdit: boolean;
  canApprove: boolean;
  canComment: boolean;
}) {
  const { slug, seriesId, localization: loc } = props;
  const [lines, setLines] = useState(props.initial);
  const declaration = useDeclaration();
  const [flaggedFirst, setFlaggedFirst] = useState(true);
  const [cursor, setCursor] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const base = `/api/w/${slug}/localizations/${loc.id}`;
  const rowRefs = useRef(new Map<string, HTMLDivElement>());

  const ordered = useMemo(() => {
    if (!flaggedFirst) return lines;
    return [...lines].sort(
      (a, b) => Number(b.status === "flagged") - Number(a.status === "flagged"),
    );
  }, [lines, flaggedFirst]);
  const episodes = useMemo(
    () =>
      [...new Map(lines.map((l) => [l.episode_id, l.episode_number])).entries()].sort(
        (a, b) => a[1] - b[1],
      ),
    [lines],
  );
  const approved = lines.filter((l) => l.status === "approved").length;
  const current = ordered[cursor];

  const patch = useCallback(
    async (line: Line, body: Record<string, unknown>) => {
      try {
        const out = await apiFetch<{ line: Line }>(`${base}/lines/${line.id}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        setLines((ls) => ls.map((l) => (l.id === line.id ? { ...l, ...out.line } : l)));
        return true;
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Couldn't save");
        return false;
      }
    },
    [base],
  );

  useEffect(() => {
    if (current) rowRefs.current.get(current.id)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (editing || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t.tagName === "TEXTAREA" || t.tagName === "INPUT") return;
      if (e.key === "j") setCursor((c) => Math.min(ordered.length - 1, c + 1));
      else if (e.key === "k") setCursor((c) => Math.max(0, c - 1));
      else if (e.key === "a" && current && props.canApprove)
        void patch(current, {
          action: current.status === "approved" ? "unapprove" : "approve",
        }).then((ok) => ok && setCursor((c) => Math.min(ordered.length - 1, c + 1)));
      else if (e.key === "e" && current && props.canEdit) {
        e.preventDefault();
        setEditing(current.id);
        setDraft(current.target_text ?? "");
      } else return;
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, ordered, current, patch, props.canApprove, props.canEdit]);

  async function approveEpisode(episodeId: string) {
    try {
      const out = await apiFetch<{ approved: number }>(`${base}/approve`, {
        method: "POST",
        body: JSON.stringify({ episode_id: episodeId }),
      });
      toast.success(`${out.approved} line(s) approved`);
      setLines((ls) =>
        ls.map((l) =>
          l.episode_id === episodeId &&
          (l.status === "draft" || l.status === "edited") &&
          !l.flags.length &&
          l.target_text
            ? { ...l, status: "approved" }
            : l,
        ),
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't approve");
    }
  }

  async function dubAll() {
    if (!(await declaration.confirm())) return;
    try {
      const out = await apiFetch<{ job_ids: string[] }>(`${base}/dub`, {
        method: "POST",
        body: JSON.stringify({ declaration: true }),
      });
      toast.success(
        `Dubbing ${out.job_ids.length} episode(s), two at a time. Open "dub" on an episode to check it.`,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't start dubbing");
    }
  }

  async function exportPackage() {
    if (!(await declaration.confirm())) return;
    try {
      const { job_id } = await apiFetch<{ job_id: string }>(`${base}/package`, {
        method: "POST",
        body: JSON.stringify({ declaration: true }),
      });
      toast.info("Building the delivery package…");
      const done = await pollJob(job_id, () => {}, { intervalMs: 2500 });
      if (done.state !== "completed") return toast.error(jobErrorMessage(done));
      const out = done.output as { asset_id: string; skipped: unknown[] } | undefined;
      if (out?.skipped?.length)
        toast.warning(
          `${out.skipped.length} file(s) left out: made before labelling. Dub those episodes again.`,
        );
      if (out?.asset_id)
        window.location.href = `/api/w/${props.slug}/assets/${out.asset_id}/download`;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't build the package");
    }
  }

  async function retranslate(episodeId: string) {
    try {
      const { job_id } = await apiFetch<{ job_id: string }>(`${base}/translate`, {
        method: "POST",
        body: JSON.stringify({ episode_id: episodeId }),
      });
      toast.info("Translating…");
      const done = await pollJob(job_id, () => {}, { intervalMs: 2000 });
      if (done.state !== "completed") return toast.error(jobErrorMessage(done));
      window.location.reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't translate");
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild size="sm" variant="ghost">
          <Link href={`/w/${slug}/series/${seriesId}/episodes`}>
            <ArrowLeft className="mr-1 size-4" /> Episodes
          </Link>
        </Button>
        <h1 className="text-lg font-semibold">
          {props.title}: {LANGUAGE_LABELS[props.sourceLanguage] ?? props.sourceLanguage} →{" "}
          {LANGUAGE_LABELS[loc.target_language] ?? loc.target_language}
        </h1>
        {props.canEdit && (
          <Button size="sm" variant="outline" className="ml-auto" onClick={dubAll}>
            Dub all approved episodes
          </Button>
        )}
        {props.canEdit && (
          <Button size="sm" variant="outline" onClick={exportPackage}>
            Delivery package
          </Button>
        )}
        {declaration.dialog}
        <Button asChild size="sm" variant="outline" className={props.canEdit ? "" : "ml-auto"}>
          <Link href={`/w/${slug}/series/${seriesId}/localize/${loc.target_language}/cast`}>
            Voice casting
          </Link>
        </Button>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={flaggedFirst}
            onChange={(e) => setFlaggedFirst(e.target.checked)}
          />{" "}
          Flagged first
        </label>
      </div>
      <div>
        <div className="bg-muted h-2 overflow-hidden rounded">
          <div
            className="h-full bg-emerald-600 transition-all"
            style={{ width: `${lines.length ? (approved / lines.length) * 100 : 0}%` }}
          />
        </div>
        <p className="text-muted-foreground mt-1 text-xs">
          {approved} of {lines.length} lines approved · keys: J/K move, A approve, E edit
        </p>
      </div>
      {props.canApprove && (
        <div className="flex flex-wrap gap-2 text-sm">
          {episodes.map(([id, n]) => (
            <span key={id} className="flex items-center gap-1 rounded border px-2 py-1">
              Ep {n}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => approveEpisode(id)}
                title="Approve all unflagged lines"
              >
                <Check className="size-3.5" />
              </Button>
              {props.canEdit && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => retranslate(id)}
                  title="Re-translate draft and flagged lines"
                >
                  ↻
                </Button>
              )}
              <Link
                className="text-xs underline"
                href={`/w/${slug}/series/${seriesId}/localize/${loc.target_language}/qa/${id}`}
              >
                dub
              </Link>
            </span>
          ))}
        </div>
      )}
      <div className="divide-y rounded border">
        {ordered.map((l, i) => (
          <div
            key={l.id}
            ref={(el) => {
              if (el) rowRefs.current.set(l.id, el);
            }}
            onClick={() => setCursor(i)}
            className={`grid gap-3 p-3 text-sm md:grid-cols-2 ${i === cursor ? "bg-accent/60" : ""}`}
          >
            <div>
              <div className="text-muted-foreground mb-1 text-xs">
                Ep {l.episode_number} · {l.character ?? ""}
              </div>
              <ScriptText text={l.source_text} language={props.sourceLanguage} as="p" />
            </div>
            <div>
              <div className="mb-1 flex flex-wrap items-center gap-1">
                <Badge
                  variant={
                    l.status === "approved"
                      ? "default"
                      : l.status === "flagged"
                        ? "destructive"
                        : "secondary"
                  }
                >
                  {l.status}
                </Badge>
                {l.flags.map((f) => (
                  <Badge key={f} variant="outline">
                    {FLAG_LABELS[f] ?? f}
                  </Badge>
                ))}
              </div>
              {editing === l.id ? (
                <div className="space-y-2">
                  <Textarea
                    autoFocus
                    value={draft}
                    lang={loc.target_language}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setEditing(null);
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey))
                        void patch(l, { action: "edit", target_text: draft }).then(
                          (ok) => ok && setEditing(null),
                        );
                    }}
                  />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      onClick={() =>
                        patch(l, { action: "edit", target_text: draft }).then(
                          (ok) => ok && setEditing(null),
                        )
                      }
                    >
                      Save
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : l.target_text ? (
                <ScriptText text={l.target_text} language={loc.target_language} as="p" />
              ) : (
                <p className="text-muted-foreground italic">Not translated yet</p>
              )}
              {props.canComment && (
                <input
                  className="text-muted-foreground mt-1 w-full bg-transparent text-xs outline-none"
                  placeholder="Add a note…"
                  defaultValue={l.notes ?? ""}
                  onBlur={(e) =>
                    e.target.value !== (l.notes ?? "") &&
                    void patch(l, { action: "note", notes: e.target.value || null })
                  }
                />
              )}
            </div>
          </div>
        ))}
      </div>
      <SubtitlesCard base={base} episodes={episodes} canExport={props.canEdit} slug={slug} />
    </div>
  );
}

function SubtitlesCard({
  base,
  episodes,
  canExport,
  slug,
}: {
  base: string;
  episodes: [string, number][];
  canExport: boolean;
  slug: string;
}) {
  const [opts, setOpts] = useState({
    roman: false,
    bom: false,
    crlf: false,
    speaker_prefix: false,
  });
  const [episode, setEpisode] = useState(episodes[0]?.[0] ?? "");
  const [preview, setPreview] = useState<{
    srt: string;
    errors: SrtError[];
    missing: number;
  } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);

  async function check() {
    try {
      setPreview(
        await apiFetch(`${base}/srt`, {
          method: "PUT",
          body: JSON.stringify({ episode_id: episode, options: opts }),
        }),
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't build subtitles");
    }
  }

  async function exportAll() {
    try {
      const { job_id } = await apiFetch<{ job_id: string }>(`${base}/srt`, {
        method: "POST",
        body: JSON.stringify({ options: opts }),
      });
      setProgress(0);
      const done = await pollJob(job_id, (j) => setProgress(j.progress ?? 0), { intervalMs: 2000 });
      if (done.state !== "completed") return toast.error(jobErrorMessage(done));
      const { url } = await apiFetch<{ url: string }>(
        `/api/w/${slug}/assets/${(done.output as { asset_id: string }).asset_id}/download`,
      );
      window.location.href = url;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    } finally {
      setProgress(null);
    }
  }

  const toggle = (k: keyof typeof opts) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setOpts((o) => ({ ...o, [k]: e.target.checked }));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Subtitles className="size-4" /> Subtitles (SRT)
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground text-xs">
          Built from approved lines. Timing is estimated from the script until a dub exists.
        </p>
        <div className="flex flex-wrap gap-4">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={opts.roman} onChange={toggle("roman")} /> Roman script
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={opts.speaker_prefix}
              onChange={toggle("speaker_prefix")}
            />{" "}
            Speaker names
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={opts.bom} onChange={toggle("bom")} /> UTF-8 BOM
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={opts.crlf} onChange={toggle("crlf")} /> Windows line
            endings
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="rounded border bg-transparent px-2 py-1"
            value={episode}
            onChange={(e) => setEpisode(e.target.value)}
          >
            {episodes.map(([id, n]) => (
              <option key={id} value={id}>
                Episode {n}
              </option>
            ))}
          </select>
          <Button size="sm" variant="outline" disabled={!episode} onClick={check}>
            Preview and check
          </Button>
          {canExport && (
            <Button size="sm" disabled={progress !== null} onClick={exportAll}>
              {progress !== null ? `Exporting… ${Math.round(progress)}%` : "Export all (ZIP)"}
            </Button>
          )}
        </div>
        {preview && (
          <div className="space-y-2">
            {preview.missing > 0 && (
              <p className="text-amber-700">
                {preview.missing} dialogue line(s) are not approved yet and are left out.
              </p>
            )}
            {preview.errors.length ? (
              <ul className="text-destructive list-disc pl-5">
                {preview.errors.map((e, i) => (
                  <li key={i}>
                    Cue {e.cue}: {e.message}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-emerald-700">No subtitle problems found.</p>
            )}
            <pre className="bg-muted max-h-72 overflow-auto rounded p-2 text-xs whitespace-pre-wrap">
              {preview.srt}
            </pre>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
