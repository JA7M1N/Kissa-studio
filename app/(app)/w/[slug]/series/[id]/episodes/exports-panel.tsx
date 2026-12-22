"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import { Download } from "lucide-react";
import { apiFetch, jobErrorMessage, pollJob } from "@/lib/client-api";
import { DEFAULT_AI_DISCLOSURE, type ExportKind } from "@/lib/schemas/exports";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Row = { id: string; kind: string; bytes: number; created_at: string; metadata: { filename?: string; export_kind?: string; episodes?: number[] } };

const KINDS: { value: ExportKind; label: string }[] = [
  { value: "package", label: "Writers' package (ZIP)" },
  { value: "pdf", label: "PDF script" },
  { value: "fountain", label: "Fountain" },
  { value: "xlsx", label: "Excel production sheet" },
  { value: "json", label: "JSON (AI video tools)" },
];

/** Export scripts: format, range, approved-only, credits, disclosure, shot list. */
export function ExportsPanel({ slug, seriesId, initial, episodeCount }: { slug: string; seriesId: string; initial: Row[]; episodeCount: number }) {
  const [rows, setRows] = useState(initial);
  const [kind, setKind] = useState<ExportKind>("package");
  const [approvedOnly, setApprovedOnly] = useState(true);
  const [from, setFrom] = useState(1);
  const [to, setTo] = useState(Math.min(10, Math.max(1, episodeCount)));
  const [beats, setBeats] = useState(false);
  const [shots, setShots] = useState(false);
  const [credits, setCredits] = useState("");
  const [disclosure, setDisclosure] = useState(DEFAULT_AI_DISCLOSURE);
  const [watermark, setWatermark] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const base = `/api/w/${slug}/series/${seriesId}/exports`;
  const reload = useCallback(async () => setRows((await apiFetch<{ exports: Row[] }>(base)).exports), [base]);

  async function run() {
    try {
      const options = {
        approved_only: approvedOnly,
        from,
        to,
        include_beats: beats,
        shot_list: shots,
        credited_writers: credits.trim() ? credits.split(",").map((c) => c.trim()).filter(Boolean) : undefined,
        ai_disclosure: disclosure,
        watermark: watermark.trim() || undefined,
      };
      const { job_id } = await apiFetch<{ job_id: string }>(base, { method: "POST", body: JSON.stringify({ kind, options }) });
      setProgress(0);
      const done = await pollJob(job_id, (j) => setProgress(j.progress ?? 0), { intervalMs: 2000 });
      if (done.state !== "completed") return toast.error(jobErrorMessage(done));
      const out = done.output as { asset_id: string };
      await reload();
      await download(out.asset_id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    } finally {
      setProgress(null);
    }
  }

  async function download(id: string) {
    const { url } = await apiFetch<{ url: string }>(`/api/w/${slug}/assets/${id}/download`);
    window.location.href = url;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Exports</CardTitle>
        <CardDescription>Files are generated in the background; download links last one hour.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="grid gap-3 md:grid-cols-2">
          <Select value={kind} onValueChange={(v) => setKind(v as ExportKind)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {KINDS.map((k) => (
                <SelectItem key={k.value} value={k.value}>
                  {k.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="flex items-center gap-2">
            Episodes <Input type="number" min={1} value={from} onChange={(e) => setFrom(Number(e.target.value))} className="w-20" /> to{" "}
            <Input type="number" min={from} value={to} onChange={(e) => setTo(Number(e.target.value))} className="w-20" />
          </div>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={approvedOnly} onChange={(e) => setApprovedOnly(e.target.checked)} /> Approved versions only
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={beats} onChange={(e) => setBeats(e.target.checked)} /> Include beat summary page (PDF)
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={shots} onChange={(e) => setShots(e.target.checked)} /> Generate shot lists (Excel, JSON, package)
          </label>
          <Input placeholder="Watermark (optional)" value={watermark} onChange={(e) => setWatermark(e.target.value)} />
          <Input placeholder="Credited writers, comma separated (default: authors of the versions)" value={credits} onChange={(e) => setCredits(e.target.value)} className="md:col-span-2" />
          <Input value={disclosure} onChange={(e) => setDisclosure(e.target.value)} className="md:col-span-2" title="AI-assisted drafting disclosure on the title page" />
        </div>
        <Button disabled={progress !== null || to < from} onClick={run}>
          <Download className="mr-1 size-4" /> {progress !== null ? `Exporting… ${Math.round(progress)}%` : "Export"}
        </Button>
        {rows.length > 0 && (
          <ul className="divide-y">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center gap-2 py-1.5">
                <span className="truncate">{r.metadata.filename ?? r.kind}</span>
                <span className="text-muted-foreground text-xs">
                  {(r.bytes / 1024).toFixed(0)} KB · {new Date(r.created_at).toLocaleString("en-IN")}
                </span>
                <Button size="sm" variant="ghost" className="ml-auto" onClick={() => download(r.id).catch((e) => toast.error(e.message))}>
                  Download
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
