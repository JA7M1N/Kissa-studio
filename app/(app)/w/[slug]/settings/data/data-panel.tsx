"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch, jobErrorMessage, pollJob } from "@/lib/client-api";

export function DataPanel({ slug }: { slug: string }) {
  const router = useRouter();
  const [progress, setProgress] = useState<number | null>(null);
  const [confirm, setConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);

  async function exportAll() {
    try {
      setProgress(0);
      const { job_id } = await apiFetch<{ job_id: string }>(`/api/w/${slug}/data`, { method: "POST" });
      const done = await pollJob(job_id, (j) => setProgress(j.progress ?? 0), { intervalMs: 2500 });
      if (done.state !== "completed") throw new Error(jobErrorMessage(done));
      const { key } = done.output as { key: string };
      const { url } = await apiFetch<{ url: string }>(`/api/w/${slug}/data?key=${encodeURIComponent(key)}`);
      window.location.href = url;
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setProgress(null);
    }
  }

  async function deleteWorkspace() {
    setDeleting(true);
    try {
      await apiFetch(`/api/w/${slug}/data`, { method: "DELETE", body: JSON.stringify({ confirm_slug: confirm }) });
      toast.success("Workspace deleted. Contact support within 30 days to restore it.");
      router.push("/");
    } catch (e) {
      toast.error((e as Error).message);
      setDeleting(false);
    }
  }

  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="text-2xl font-semibold">Your data</h1>
      <Card>
        <CardHeader>
          <CardTitle>Export everything</CardTitle>
          <CardDescription>A ZIP with every bible, script, translation, comment, consent record and your media files. You own all of it.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button onClick={exportAll} disabled={progress !== null}>
            {progress !== null ? `Preparing… ${progress}%` : "Export all data"}
          </Button>
        </CardContent>
      </Card>
      <Card className="border-destructive/50">
        <CardHeader>
          <CardTitle>Delete this workspace</CardTitle>
          <CardDescription>
            Everyone loses access at once. After 30 days all data and files are permanently deleted. Export first if you want a copy.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Label htmlFor="confirm-slug">Type <code>{slug}</code> to confirm</Label>
          <Input id="confirm-slug" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
          <Button variant="destructive" disabled={confirm !== slug || deleting} onClick={deleteWorkspace}>
            Delete workspace
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
