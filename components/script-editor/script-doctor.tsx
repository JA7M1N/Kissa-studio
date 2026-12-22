"use client";

import { useEffect, useState } from "react";
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { Stethoscope } from "lucide-react";
import { apiFetch, jobErrorMessage, pollJob } from "@/lib/client-api";
import { CURRENT_RUBRIC } from "@/lib/eval/rubric";
import type { EpisodeEval, StoredLineComment } from "@/lib/schemas/eval";
import type { Block } from "@/lib/schemas/script";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export interface DoctorEval {
  id: string;
  overall: number;
  model: string;
  created_at: string | Date;
  scores: { dimensions: EpisodeEval["scores"]; top_3_fixes: string[]; version_id: string };
  comments: StoredLineComment[];
}

const color = (s: number) => (s <= 4 ? "#dc2626" : s < 7 ? "#f59e0b" : "#16a34a");
const SEVERITY = { critical: "bg-red-100 text-red-800", warn: "bg-amber-100 text-amber-800", info: "bg-blue-100 text-blue-800" };

/** Script Doctor panel: run, scores chart, top fixes, line comments with Accept / Dismiss. */
export function ScriptDoctor(props: {
  base: string;
  initial: DoctorEval | null;
  canRun: boolean;
  canApply: boolean;
  dirty: boolean;
  blocks: Block[];
  lang: string;
  onVersion: (versionId: string) => Promise<void>;
}) {
  const [ev, setEv] = useState<DoctorEval | null>(props.initial);
  const [progress, setProgress] = useState<number | null>(null);

  // Mark blocks with open doctor comments in the editor.
  useEffect(() => {
    const root = document.querySelector(".script-editor");
    if (!root) return;
    root.querySelectorAll("[data-doctor]").forEach((el) => el.removeAttribute("data-doctor"));
    for (const c of ev?.comments ?? []) if (c.status === "open") root.querySelector(`[data-id="${CSS.escape(c.block_id)}"]`)?.setAttribute("data-doctor", c.severity);
  }, [ev, props.blocks]);

  async function run() {
    try {
      const { job_id } = await apiFetch<{ job_id: string }>(`${props.base}/evaluate`, { method: "POST" });
      setProgress(0);
      const done = await pollJob(job_id, (j) => setProgress(j.progress ?? 0), { intervalMs: 2500 });
      if (done.state !== "completed") return toast.error(jobErrorMessage(done));
      const r = await apiFetch<{ evaluation: DoctorEval }>(`${props.base}/evaluate`);
      setEv(r.evaluation);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Script Doctor failed");
    } finally {
      setProgress(null);
    }
  }

  async function act(c: StoredLineComment, action: "accept" | "dismiss") {
    if (!ev) return;
    try {
      const r = await apiFetch<{ version: { id: string; version_no: number } | null }>(`${props.base}/evaluations/${ev.id}/comments/${c.id}`, { method: "POST", body: JSON.stringify({ action }) });
      setEv({ ...ev, comments: ev.comments.map((x) => (x.id === c.id ? { ...x, status: action === "accept" ? "accepted" : "dismissed" } : x)) });
      if (r.version) {
        await props.onVersion(r.version.id);
        toast.success(`Applied as v${r.version.version_no}`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not apply");
    }
  }

  const data = ev ? CURRENT_RUBRIC.dimensions.map((d) => ({ label: d.label, score: ev.scores.dimensions[d.key]?.score ?? 0, reason: ev.scores.dimensions[d.key]?.reason })) : [];
  const textOf = (id: string) => {
    const b = props.blocks.find((x) => x.id === id);
    return b && "text" in b ? b.text : null;
  };
  const open = ev?.comments.filter((c) => c.status === "open") ?? [];

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-sm">Script Doctor</CardTitle>
        {props.canRun && (
          <Button size="sm" variant="outline" disabled={progress !== null} onClick={run}>
            <Stethoscope /> {progress !== null ? `Running… ${Math.round(progress)}%` : ev ? "Run again" : "Run Script Doctor"}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {!ev && <p className="text-muted-foreground">Scores the episode on 10 dimensions with a different AI model from the one that drafted it.</p>}
        {ev && (
          <>
            <p>
              Overall <b className="tabular-nums">{ev.overall.toFixed(1)}</b>/10 <span className="text-muted-foreground text-xs">· {ev.model.split(":")[1] ?? ev.model}</span>
            </p>
            <div className="h-64">
              <ResponsiveContainer>
                <BarChart data={data} layout="vertical" margin={{ left: 0, right: 8 }}>
                  <XAxis type="number" domain={[0, 10]} hide />
                  <YAxis type="category" dataKey="label" width={118} tick={{ fontSize: 11 }} />
                  <Tooltip formatter={(v) => [v, "Score"]} labelFormatter={(l, p) => `${l}: ${p?.[0]?.payload?.reason ?? ""}`} />
                  <Bar dataKey="score" barSize={10}>
                    {data.map((d) => (
                      <Cell key={d.label} fill={color(d.score)} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div>
              <p className="font-medium">Top fixes</p>
              <ol className="list-decimal pl-5">
                {ev.scores.top_3_fixes.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ol>
            </div>
            <div className="space-y-2">
              <p className="font-medium">Line comments ({open.length} open)</p>
              {props.dirty && open.some((c) => c.suggested_text) && <p className="text-muted-foreground text-xs">Save your changes before accepting suggestions.</p>}
              {open.map((c) => (
                <div key={c.id} className="space-y-1 rounded border p-2">
                  <span className={`rounded px-1.5 text-xs ${SEVERITY[c.severity]}`}>{c.severity}</span>
                  {textOf(c.block_id) && (
                    <button type="button" className="script-text text-muted-foreground block border-l-2 pl-2 text-left text-xs" lang={props.lang} onClick={() => document.querySelector(`[data-id="${CSS.escape(c.block_id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" })}>
                      {textOf(c.block_id)}
                    </button>
                  )}
                  <p>{c.comment}</p>
                  {c.suggested_text && (
                    <p className="script-text rounded bg-green-50 p-1" lang={props.lang}>
                      → {c.suggested_text}
                    </p>
                  )}
                  {props.canApply && (
                    <div className="flex gap-2">
                      {c.suggested_text && (
                        <Button size="sm" variant="secondary" disabled={props.dirty} onClick={() => act(c, "accept")}>
                          Accept
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => act(c, "dismiss")}>
                        Dismiss
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
