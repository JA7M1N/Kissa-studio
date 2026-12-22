"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, Wand2 } from "lucide-react";
import { apiFetch, jobErrorMessage, pollJob } from "@/lib/client-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ReviewLinkDialog } from "./review-link-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type Row = {
  id: string;
  number: number;
  title: string | null;
  status: string;
  assignee_id: string | null;
  has_beat: boolean;
  version_no: number | null;
  est_total_ms: number | null;
  continuity: number | null;
};

const STATUS: Record<string, string> = {
  planned: "bg-muted text-muted-foreground",
  drafting: "bg-blue-100 text-blue-800",
  draft: "bg-amber-100 text-amber-800",
  in_review: "bg-purple-100 text-purple-800",
  approved: "bg-green-100 text-green-800",
  locked: "bg-green-200 text-green-900",
};

export function EpisodesTable(props: {
  slug: string;
  seriesId: string;
  title: string;
  userId: string;
  canGenerateAll: boolean;
  canWrite: boolean;
  canApprove: boolean;
  format: { min: number; max: number };
  initial: Row[];
}) {
  const [rows, setRows] = useState<Row[]>(props.initial);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [job, setJob] = useState<{ progress: number } | null>(null);
  const base = `/api/w/${props.slug}/series/${props.seriesId}/episodes`;
  const reload = useCallback(async () => setRows((await apiFetch<{ episodes: Row[] }>(base)).episodes), [base]);
  const mayGenerate = (r: Row) => r.has_beat && (props.canGenerateAll || (props.canWrite && r.assignee_id === props.userId));

  async function generate(ids: string[]) {
    try {
      const { job_id } = await apiFetch<{ job_id: string }>(`${base}/draft`, { method: "POST", body: JSON.stringify({ episode_ids: ids }) });
      setJob({ progress: 0 });
      await reload();
      const done = await pollJob(job_id, (j) => setJob({ progress: j.progress ?? 0 }), { intervalMs: 3000 });
      if (done.state === "completed") {
        const out = done.output as { results?: { error?: string }[] } | null;
        const failed = out?.results?.filter((r) => r.error).length ?? 0;
        if (failed) toast.warning(`${failed} episode(s) failed to draft`);
        else toast.success(ids.length === 1 ? "Draft ready" : `${ids.length} drafts ready`);
      } else toast.error(jobErrorMessage(done));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not start generation");
    } finally {
      setJob(null);
      setSelected(new Set());
      await reload().catch(() => undefined);
    }
  }

  const sel = rows.filter((r) => selected.has(r.id) && mayGenerate(r));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{props.title} · Episodes</h1>
          <p className="text-muted-foreground text-sm">
            Target length {props.format.min}–{props.format.max} s per episode.{" "}
            <Link className="underline" href={`/w/${props.slug}/series/${props.seriesId}/beats`}>
              Beat sheet
            </Link>
          </p>
        </div>
        <div className="flex items-center gap-2">
          {props.canApprove && <ReviewLinkDialog slug={props.slug} seriesId={props.seriesId} approved={rows.filter((r) => r.status === "approved")} />}
          {job && <span className="text-muted-foreground text-sm tabular-nums">Generating… {Math.round(job.progress)}%</span>}
          <Button disabled={!!job || sel.length === 0} onClick={() => generate(sel.map((r) => r.id))}>
            <Wand2 className="mr-1 size-4" /> Generate {sel.length > 1 ? `${sel.length} drafts` : "draft"}
          </Button>
        </div>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8" />
            <TableHead className="w-12">#</TableHead>
            <TableHead>Title</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Version</TableHead>
            <TableHead>Est. length</TableHead>
            <TableHead>Continuity</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const secs = r.est_total_ms ? Math.round(r.est_total_ms / 1000) : null;
            const off = secs !== null && (secs < props.format.min * 0.85 || secs > props.format.max * 1.15);
            return (
              <TableRow key={r.id}>
                <TableCell>
                  <input
                    type="checkbox"
                    aria-label={`Select episode ${r.number}`}
                    disabled={!mayGenerate(r) || !!job}
                    checked={selected.has(r.id)}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(r.id);
                      else next.delete(r.id);
                      setSelected(next);
                    }}
                  />
                </TableCell>
                <TableCell className="tabular-nums">{r.number}</TableCell>
                <TableCell className="script-text">
                  <Link className="hover:underline" href={`/w/${props.slug}/series/${props.seriesId}/episodes/${r.id}`}>
                    {r.title ?? <span className="text-muted-foreground">Untitled</span>}
                  </Link>
                </TableCell>
                <TableCell>
                  <span className={`rounded px-2 py-0.5 text-xs ${STATUS[r.status] ?? ""}`}>{r.status.replace("_", " ")}</span>
                </TableCell>
                <TableCell className="tabular-nums">{r.version_no ? `v${r.version_no}` : "–"}</TableCell>
                <TableCell className={`tabular-nums ${off ? "text-red-700" : ""}`}>{secs !== null ? `${secs} s` : "–"}</TableCell>
                <TableCell>
                  {r.continuity ? (
                    <Badge variant="outline" className="gap-1 text-amber-800">
                      <AlertTriangle className="size-3" /> {r.continuity}
                    </Badge>
                  ) : r.version_no ? (
                    "None"
                  ) : (
                    "–"
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {!r.has_beat ? (
                    <span className="text-muted-foreground text-xs">No beat</span>
                  ) : mayGenerate(r) ? (
                    <Button size="sm" variant="outline" disabled={!!job} onClick={() => generate([r.id])}>
                      {r.version_no ? "Regenerate" : "Generate"}
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
