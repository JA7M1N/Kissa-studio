"use client";

import { useDeclaration } from "@/components/app/declaration-dialog";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Plus, Sparkles, Trash2, Undo2 } from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import {
  LIPSYNC_MODELS,
  validateSegments,
  type Segment,
  type SegmentState,
} from "@/lib/lipsync/segments";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

type Job = {
  id: string;
  status: string;
  cost_paise: number | null;
  segments: SegmentState[];
  logs: { rejected?: number[]; error?: string; estimate?: Estimate };
  url: string | null;
};
type Estimate = { seconds: number; frames: number; vendor_paise: number; customer_paise: number };

const sec = (ms: number) => (ms / 1000).toFixed(2);
const toMs = (s: string) => Math.round(Number(s) * 1000);
const rupees = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** Lip-sync (beta): mark close-ups, see the cost first, submit, compare, reject a segment. */
export function LipsyncPanel(props: {
  slug: string;
  localizationId: string;
  episodeId: string;
  durationMs: number;
  dubbedUrl: string | null;
  canEdit: boolean;
}) {
  const base = `/api/w/${props.slug}/localizations/${props.localizationId}/qa/${props.episodeId}/lipsync`;
  const [segments, setSegments] = useState<Segment[]>([]);
  const [model, setModel] = useState<(typeof LIPSYNC_MODELS)[number]>("lipsync-2-pro");
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const declaration = useDeclaration();
  const problem = segments.length
    ? validateSegments(segments, props.durationMs)
    : "Add at least one close-up segment";

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const r = await apiFetch<{ job: Job | null }>(base).catch(() => null);
      if (stop || !r) return;
      setJob(r.job);
      if (r.job && !["done", "failed"].includes(r.job.status)) setTimeout(tick, 5000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [base]);

  useEffect(() => {
    setEstimate(null);
    if (problem) return;
    const t = setTimeout(() => {
      apiFetch<Estimate>(`${base}/estimate`, {
        method: "POST",
        body: JSON.stringify({ model, segments }),
      })
        .then(setEstimate)
        .catch(() => setEstimate(null));
    }, 300);
    return () => clearTimeout(t);
  }, [base, model, segments, problem]);

  async function suggest() {
    setBusy(true);
    try {
      const r = await apiFetch<{ segments: Segment[]; note: string | null }>(`${base}/suggest`);
      if (r.note) toast.info(r.note);
      else if (!r.segments.length) toast.info("No close-ups found in the shot list");
      setSegments(r.segments);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (
      !estimate ||
      !confirm(`Lip-sync ${estimate.seconds}s for about ${rupees(estimate.customer_paise)}?`)
    )
      return;
    setBusy(true);
    try {
      if (!(await declaration.confirm())) return;
      await apiFetch(base, {
        method: "POST",
        body: JSON.stringify({ model, segments, declaration: true }),
      });
      toast.success("Lip-sync started. This can take a while.");
      const r = await apiFetch<{ job: Job | null }>(base);
      setJob(r.job);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function reject(index: number) {
    if (!job) return;
    try {
      await apiFetch(`/api/w/${props.slug}/lipsync/${job.id}/segments/${index}/reject`, {
        method: "POST",
      });
      toast.success("Restoring the original for that segment");
      setJob({
        ...job,
        status: "processing",
        logs: { ...job.logs, rejected: [...(job.logs.rejected ?? []), index] },
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  const running = job && !["done", "failed"].includes(job.status);
  return (
    <Card>
      {declaration.dialog}
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          Lip-sync <Badge variant="secondary">Beta</Badge>
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Re-render mouths on close-ups only. Each segment is 1–30 seconds. You see the price before
          anything is sent.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {props.canEdit && !running && (
          <div className="space-y-2">
            {segments.map((s, i) => (
              <div key={i} className="flex items-center gap-2 text-sm">
                <span className="w-6 text-muted-foreground">{i + 1}</span>
                <Input
                  aria-label="Start (s)"
                  className="w-24"
                  type="number"
                  step="0.04"
                  value={sec(s.start_ms)}
                  onChange={(e) =>
                    setSegments(
                      segments.map((x, j) =>
                        j === i ? { ...x, start_ms: toMs(e.target.value) } : x,
                      ),
                    )
                  }
                />
                <span>to</span>
                <Input
                  aria-label="End (s)"
                  className="w-24"
                  type="number"
                  step="0.04"
                  value={sec(s.end_ms)}
                  onChange={(e) =>
                    setSegments(
                      segments.map((x, j) =>
                        j === i ? { ...x, end_ms: toMs(e.target.value) } : x,
                      ),
                    )
                  }
                />
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Remove segment"
                  onClick={() => setSegments(segments.filter((_, j) => j !== i))}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setSegments([
                    ...segments,
                    {
                      start_ms: segments.at(-1)?.end_ms ?? 0,
                      end_ms: Math.min(props.durationMs, (segments.at(-1)?.end_ms ?? 0) + 3000),
                    },
                  ])
                }
              >
                <Plus className="size-3.5" /> Add segment
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={suggest}>
                <Sparkles className="size-3.5" /> Suggest close-ups
              </Button>
              <select
                className="h-8 rounded-md border bg-background px-2 text-sm"
                value={model}
                onChange={(e) => setModel(e.target.value as typeof model)}
                aria-label="Model"
              >
                {LIPSYNC_MODELS.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </div>
            {problem ? (
              <p className="text-sm text-muted-foreground">{problem}</p>
            ) : estimate ? (
              <p className="text-sm">
                {estimate.seconds}s, {estimate.frames} frames. Price{" "}
                <strong>{rupees(estimate.customer_paise)}</strong>{" "}
                <span className="text-muted-foreground">
                  (vendor cost about {rupees(estimate.vendor_paise)})
                </span>
              </p>
            ) : null}
            <Button disabled={busy || !!problem || !estimate} onClick={submit}>
              Lip-sync {segments.length} segment{segments.length === 1 ? "" : "s"}
            </Button>
          </div>
        )}
        {job && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm">
              Status{" "}
              <Badge variant={job.status === "failed" ? "destructive" : "outline"}>
                {job.status}
              </Badge>
              {job.cost_paise != null && job.status === "done" && (
                <span className="text-muted-foreground">cost {rupees(job.cost_paise)}</span>
              )}
            </div>
            {job.logs.error && <p className="text-sm text-destructive">{job.logs.error}</p>}
            <ul className="space-y-1 text-sm">
              {job.segments.map((s) => {
                const rejected = job.logs.rejected?.includes(s.index);
                return (
                  <li key={s.index} className="flex items-center gap-2">
                    <span className="tabular-nums">
                      {sec(s.start_ms)}–{sec(s.end_ms)}s
                    </span>
                    <Badge
                      variant={s.status === "completed" && !rejected ? "secondary" : "outline"}
                    >
                      {rejected ? "original kept" : s.status}
                    </Badge>
                    {s.error && <span className="text-xs text-destructive">{s.error}</span>}
                    {props.canEdit &&
                      job.status === "done" &&
                      s.status === "completed" &&
                      !rejected && (
                        <Button size="sm" variant="ghost" onClick={() => reject(s.index)}>
                          <Undo2 className="size-3.5" /> Reject
                        </Button>
                      )}
                  </li>
                );
              })}
            </ul>
            {job.url && (
              <div className="grid gap-3 sm:grid-cols-2">
                <figure>
                  <figcaption className="mb-1 text-xs text-muted-foreground">
                    Before (dub only)
                  </figcaption>
                  {props.dubbedUrl && (
                    <video
                      controls
                      className="max-h-[50vh] rounded bg-black"
                      src={props.dubbedUrl}
                    />
                  )}
                </figure>
                <figure>
                  <figcaption className="mb-1 text-xs text-muted-foreground">
                    After (lip-synced)
                  </figcaption>
                  <video controls className="max-h-[50vh] rounded bg-black" src={job.url} />
                </figure>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
