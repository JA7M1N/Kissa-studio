"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import { Trash2, Upload } from "lucide-react";
import { apiFetch, jobErrorMessage, pollJob } from "@/lib/client-api";
import { MAX_STYLE_FILE_BYTES, MAX_STYLE_FILES, SCENE_TYPES, STYLE_CONSENT_TEXT, STYLE_LANGUAGES, styleExt } from "@/lib/schemas/style";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

type Library = {
  consents: { id: string; name: string; signed_at: string; revoked_at: string | null }[];
  files: {
    id: string;
    filename: string;
    consent_id: string;
    status: string;
    error: string | null;
    bytes: number;
    samples: number;
    languages: Record<string, number>;
  }[];
  byLanguage: Record<string, number>;
};
type Example = { id: string; text: string; scene_type: string | null; genre: string | null; source_filename: string | null; similarity: number };

export function StyleMemory({ slug, initial }: { slug: string; initial: Library }) {
  const base = `/api/w/${slug}/style-memory`;
  const [lib, setLib] = useState(initial);
  const [confirm, setConfirm] = useState(false);
  const [name, setName] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [language, setLanguage] = useState<string>("hi");
  const [sceneType, setSceneType] = useState<string>("confrontation");
  const [examples, setExamples] = useState<Example[] | null>(null);

  const reload = useCallback(async () => setLib(await apiFetch<Library>(base)), [base]);

  function pick(list: FileList | null) {
    const chosen = Array.from(list ?? []);
    const bad = chosen.filter((f) => !styleExt(f.name) || f.size > MAX_STYLE_FILE_BYTES);
    if (bad.length) toast.error(`Skipped ${bad.map((f) => f.name).join(", ")}: use PDF, DOCX, Fountain or TXT up to 20 MB`);
    const ok = chosen.filter((f) => !bad.includes(f)).slice(0, MAX_STYLE_FILES);
    if (chosen.length - bad.length > MAX_STYLE_FILES) toast.error(`Only the first ${MAX_STYLE_FILES} files will be uploaded`);
    setFiles(ok);
  }

  async function upload() {
    setBusy("Recording consent…");
    try {
      const { consent } = await apiFetch<{ consent: { id: string } }>(`${base}/consent`, {
        method: "POST",
        body: JSON.stringify({ confirm: true, name, workspace_only: true }),
      });
      setBusy("Uploading…");
      const { uploads } = await apiFetch<{ uploads: { asset_id: string; filename: string; url: string; mime: string }[] }>(
        `${base}/uploads`,
        { method: "POST", body: JSON.stringify({ consent_id: consent.id, files: files.map((f) => ({ filename: f.name, bytes: f.size })) }) },
      );
      await Promise.all(
        uploads.map(async (u, i) => {
          const res = await fetch(u.url, { method: "PUT", body: files[i], headers: { "Content-Type": u.mime } });
          if (!res.ok) throw new Error(`Upload failed for ${u.filename}`);
        }),
      );
      const { job_id } = await apiFetch<{ job_id: string }>(`${base}/ingest`, {
        method: "POST",
        body: JSON.stringify({ asset_ids: uploads.map((u) => u.asset_id) }),
      });
      setFiles([]);
      setConfirm(false);
      await reload();
      const done = await pollJob(job_id, (j) => setBusy(`Reading and classifying scripts… ${Math.round(j.progress ?? 0)}%`));
      if (done.state === "completed") toast.success("Style samples ready");
      else toast.error(jobErrorMessage(done));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
      await reload();
    }
  }

  async function remove(id: string) {
    try {
      await apiFetch(`${base}/files/${id}`, { method: "DELETE" });
      toast.success("File and its samples deleted");
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function revoke(id: string) {
    if (!window.confirm("Revoke this consent? Every sample from these files will be deleted.")) return;
    try {
      const { job_id } = await apiFetch<{ job_id: string }>(`${base}/consent/${id}/revoke`, { method: "POST" });
      await pollJob(job_id, () => {});
      toast.success("Consent revoked and samples deleted");
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function test() {
    try {
      const { examples } = await apiFetch<{ examples: Example[] }>(`${base}/test`, {
        method: "POST",
        body: JSON.stringify({ query, language, scene_types: [sceneType] }),
      });
      setExamples(examples);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  const consentName = (id: string) => lib.consents.find((c) => c.id === id);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Style memory</h1>
        <p className="text-sm text-muted-foreground">
          Upload your studio&apos;s past scripts. Kissa retrieves matching scenes as style references when it writes for
          you. Samples are only ever used inside this workspace and never for training.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Upload scripts</CardTitle>
          <CardDescription>PDF, DOCX, Fountain or TXT · up to 20 MB each · up to 50 files per batch</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
            {STYLE_CONSENT_TEXT}
          </label>
          <label className="flex items-start gap-2 text-sm text-muted-foreground">
            <input type="checkbox" className="mt-1" checked disabled />
            Allow use only inside this workspace (default, cannot be shared)
          </label>
          <div className="space-y-1">
            <Label htmlFor="consent-name">Your full name</Label>
            <Input id="consent-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <Input type="file" multiple accept=".pdf,.docx,.fountain,.txt" onChange={(e) => pick(e.target.files)} disabled={!confirm || !!busy} />
          <div className="flex items-center gap-3">
            <Button onClick={upload} disabled={!confirm || name.trim().length < 2 || files.length === 0 || !!busy}>
              <Upload /> Upload {files.length || ""} file{files.length === 1 ? "" : "s"}
            </Button>
            {busy && <span className="text-sm text-muted-foreground">{busy}</span>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Library</CardTitle>
          <CardDescription className="flex flex-wrap gap-2">
            {Object.entries(lib.byLanguage).map(([l, n]) => (
              <Badge key={l} variant="secondary">
                {LANGUAGE_LABELS[l] ?? l}: {n}
              </Badge>
            ))}
            {Object.keys(lib.byLanguage).length === 0 && "No samples yet."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>File</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Samples</TableHead>
                <TableHead>Consent</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {lib.files.map((f) => {
                const c = consentName(f.consent_id);
                return (
                  <TableRow key={f.id}>
                    <TableCell className="font-medium">{f.filename}</TableCell>
                    <TableCell>
                      <Badge variant={f.status === "failed" ? "destructive" : "secondary"} title={f.error ?? undefined}>
                        {f.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {f.samples}
                      <span className="ml-2 text-xs text-muted-foreground">
                        {Object.entries(f.languages).map(([l, n]) => `${l} ${n}`).join(" · ")}
                      </span>
                    </TableCell>
                    <TableCell className="text-sm">
                      {c?.name}
                      {c && !c.revoked_at && (
                        <Button size="sm" variant="link" onClick={() => revoke(c.id)}>
                          Revoke
                        </Button>
                      )}
                    </TableCell>
                    <TableCell>
                      <Button size="sm" variant="ghost" onClick={() => remove(f.id)} title="Delete file and samples">
                        <Trash2 />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Test retrieval</CardTitle>
          <CardDescription>Paste a line and see which of your scenes Kissa would use as a reference.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Textarea rows={2} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Tumne mere baap ki izzat neelaam ki hai!" />
          <div className="flex gap-2">
            <Select value={language} onValueChange={setLanguage}>
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STYLE_LANGUAGES.map((l) => (
                  <SelectItem key={l} value={l}>
                    {LANGUAGE_LABELS[l] ?? l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={sceneType} onValueChange={setSceneType}>
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SCENE_TYPES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button onClick={test} disabled={query.trim().length < 3}>
              Search
            </Button>
          </div>
          {examples && examples.length === 0 && <p className="text-sm text-muted-foreground">No samples in that language yet.</p>}
          {examples?.map((e) => (
            <div key={e.id} className="rounded-md border p-3 text-sm">
              <div className="mb-1 flex gap-2 text-xs text-muted-foreground">
                <span>{e.source_filename}</span>
                {e.scene_type && <Badge variant="outline">{e.scene_type}</Badge>}
                <span>similarity {e.similarity.toFixed(2)}</span>
              </div>
              <pre className="whitespace-pre-wrap font-sans">{e.text}</pre>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
