"use client";

import { useState } from "react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/client-api";
import { AGREEMENT_TARGET, CURRENT_RUBRIC, DIMENSION_KEYS, type DimensionKey } from "@/lib/eval/rubric";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type Report = {
  items: { episode_id: string; label: string; model?: Partial<Record<DimensionKey, number>>; human?: Partial<Record<DimensionKey, number>> }[];
  report: { per_dimension: Record<DimensionKey, { agree: number; total: number; rate: number | null }>; overall: number | null; episodes: number };
};
type Candidate = { id: string; number: number; plain_text: string | null };

const pct = (r: number | null) => (r === null ? "–" : `${Math.round(r * 100)}%`);

/** Head writers score episodes on the rubric; Compare shows agreement with the model (|Δ| ≤ 1). */
export function Calibration({ slug, initial, candidates }: { slug: string; initial: Report; candidates: Candidate[] }) {
  const [data, setData] = useState(initial);
  const [active, setActive] = useState<string | null>(null);
  const [scores, setScores] = useState<Record<string, number>>({});
  const label = (id: string) => data.items.find((i) => i.episode_id === id)?.label ?? id;

  async function submit() {
    if (!active) return;
    try {
      await apiFetch(`/api/w/${slug}/evaluator`, { method: "POST", body: JSON.stringify({ episode_id: active, scores }) });
      toast.success("Scores saved");
      setActive(null);
      setScores({});
      setData(await apiFetch<Report>(`/api/w/${slug}/evaluator`));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save");
    }
  }

  const complete = DIMENSION_KEYS.every((k) => typeof scores[k] === "number");
  const cand = candidates.find((c) => c.id === active);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Evaluator calibration</h1>
        <p className="text-muted-foreground text-sm">
          Score episodes yourself on the same rubric, then compare with the Script Doctor. Agreement means your score and the model&apos;s are within 1 point. Target: {pct(AGREEMENT_TARGET)} or more.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Compare</CardTitle>
          <CardDescription>
            {data.report.episodes} episode(s) scored by both · overall agreement{" "}
            <b className={data.report.overall !== null && data.report.overall >= AGREEMENT_TARGET ? "text-green-700" : "text-amber-700"}>{pct(data.report.overall)}</b>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Dimension</TableHead>
                <TableHead>Agreement</TableHead>
                <TableHead>Pairs</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {CURRENT_RUBRIC.dimensions.map((d) => {
                const r = data.report.per_dimension[d.key];
                return (
                  <TableRow key={d.key}>
                    <TableCell>{d.label}</TableCell>
                    <TableCell className={r.rate !== null && r.rate < AGREEMENT_TARGET ? "text-amber-700" : ""}>{pct(r.rate)}</TableCell>
                    <TableCell className="tabular-nums">{r.total}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Score an episode</CardTitle>
          <CardDescription>Episodes the Script Doctor has evaluated. Your scores are stored as a human evaluation.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {data.items.map((i) => (
              <Button key={i.episode_id} size="sm" variant={active === i.episode_id ? "default" : "outline"} onClick={() => (setActive(i.episode_id), setScores({}))}>
                {i.label}
                {i.human ? " ✓" : ""}
              </Button>
            ))}
            {data.items.length === 0 && <p className="text-muted-foreground text-sm">Run the Script Doctor on a few episodes first.</p>}
          </div>
          {active && (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="script-text max-h-[480px] overflow-y-auto rounded border p-3 text-sm whitespace-pre-wrap">{cand?.plain_text ?? "No script text"}</div>
              <div className="space-y-2">
                <p className="font-medium">{label(active)}</p>
                {CURRENT_RUBRIC.dimensions.map((d) => (
                  <label key={d.key} className="flex items-center gap-2 text-sm" title={d.description_of_10}>
                    <span className="w-44">{d.label}</span>
                    <Input type="number" min={0} max={10} className="w-20" value={scores[d.key] ?? ""} onChange={(e) => setScores({ ...scores, [d.key]: Math.max(0, Math.min(10, Math.round(Number(e.target.value)))) })} />
                  </label>
                ))}
                <Button disabled={!complete} onClick={submit}>
                  Save my scores
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
