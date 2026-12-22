"use client";

import { useState } from "react";
import { toast } from "sonner";
import { HeartPulse } from "lucide-react";
import { apiFetch, jobErrorMessage, pollJob } from "@/lib/client-api";
import type { SeriesEval } from "@/lib/schemas/eval";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type Ev = { id: string; created_at: string; model: string; result: SeriesEval } | null;

/** Series health: retention risks, pacing, paywall, arcs and genre fit across the season. */
export function SeriesHealth({ slug, seriesId, initial, canRun }: { slug: string; seriesId: string; initial: Ev; canRun: boolean }) {
  const [ev, setEv] = useState<Ev>(initial);
  const [progress, setProgress] = useState<number | null>(null);
  const url = `/api/w/${slug}/series/${seriesId}/evaluate`;

  async function run() {
    try {
      const { job_id } = await apiFetch<{ job_id: string }>(url, { method: "POST" });
      setProgress(0);
      const done = await pollJob(job_id, (j) => setProgress(j.progress ?? 0), { intervalMs: 2500 });
      if (done.state !== "completed") return toast.error(jobErrorMessage(done));
      setEv((await apiFetch<{ evaluation: Ev }>(url)).evaluation);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Series evaluation failed");
    } finally {
      setProgress(null);
    }
  }

  const r = ev?.result;
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-base">Series health</CardTitle>
        {canRun && (
          <Button size="sm" variant="outline" disabled={progress !== null} onClick={run}>
            <HeartPulse className="mr-1 size-4" /> {progress !== null ? `Checking… ${Math.round(progress)}%` : ev ? "Check again" : "Check series health"}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {!r && <p className="text-muted-foreground">Looks at every beat, score and summary for retention risks, pacing and the paywall.</p>}
        {r && (
          <>
            <p>{r.overall}</p>
            {r.retention_risks.length > 0 && (
              <div>
                <p className="font-medium">Retention risks</p>
                <ul className="list-disc pl-5">
                  {r.retention_risks.map((x) => (
                    <li key={x.episode_range + x.reason}>
                      <b>Ep {x.episode_range}:</b> {x.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <dl className="grid gap-2 md:grid-cols-2">
              {(
                [
                  ["Paywall", r.paywall_assessment],
                  ["Pacing", r.pacing_notes],
                  ["Character arcs", r.character_arc_notes],
                  ["Genre fit", r.genre_fit_notes],
                ] as const
              ).map(([k, v]) => (
                <div key={k}>
                  <dt className="font-medium">{k}</dt>
                  <dd className="text-muted-foreground">{v}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </CardContent>
    </Card>
  );
}
