"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Play } from "lucide-react";
import { apiFetch, jobErrorMessage, pollJob } from "@/lib/client-api";
import { AGE_BANDS, REGIONS, TIMBRES, VOICE_GENDERS, type VoiceAttributes } from "@/lib/schemas/voice";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import { Button } from "@/components/ui/button";

type Voice = { id: string; display_name: string; provider: string; language: string; attributes: VoiceAttributes; active: boolean; sample_key: string | null };
const LAUNCH = ["hi", "ta", "te", "en-IN", "kn", "bn", "mr"];
const SCALES = ["energy", "pitch", "warmth", "pace"] as const;
const ENUMS = { age_band: AGE_BANDS, gender: VOICE_GENDERS, timbre: TIMBRES, region: REGIONS } as const;

export function VoiceTagger({ language, counts, initial }: { language: string; counts: Record<string, { total: number; tagged: number }>; initial: Voice[] }) {
  const [rows, setRows] = useState(initial);
  const [busy, setBusy] = useState(false);

  async function save(v: Voice, patch: Partial<VoiceAttributes> | null, active?: boolean) {
    const attributes = { ...v.attributes, ...(patch ?? {}) };
    for (const k of Object.keys(attributes) as (keyof VoiceAttributes)[]) if (attributes[k] === undefined || (attributes[k] as unknown) === "") delete attributes[k];
    try {
      const out = await apiFetch<{ voice: Voice }>(`/api/admin/voices/${v.id}`, { method: "PATCH", body: JSON.stringify({ attributes, active }) });
      setRows((rs) => rs.map((r) => (r.id === v.id ? out.voice : r)));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save");
    }
  }

  async function sync() {
    setBusy(true);
    try {
      const r = await apiFetch<{ seen: number; added: number }>(`/api/admin/voices/sync`, { method: "POST", body: JSON.stringify({ languages: LAUNCH }) });
      toast.success(`Seen ${r.seen}, added ${r.added}`);
      window.location.reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Sync failed");
    } finally {
      setBusy(false);
    }
  }

  async function samples() {
    setBusy(true);
    try {
      const { job_id } = await apiFetch<{ job_id: string }>(`/api/admin/voices/samples`, { method: "POST", body: JSON.stringify({ language }) });
      const done = await pollJob(job_id, () => {}, { intervalMs: 3000 });
      if (done.state !== "completed") toast.error(jobErrorMessage(done));
      else window.location.reload();
    } finally {
      setBusy(false);
    }
  }

  async function play(v: Voice) {
    try {
      const { url } = await apiFetch<{ url: string }>(`/api/admin/voices/${v.id}`, { method: "GET" });
      void new Audio(url).play();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No sample");
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-6">
      <h1 className="text-xl font-semibold">Voice library</h1>
      <div className="flex flex-wrap gap-2 text-sm">
        {LAUNCH.map((l) => (
          <Link key={l} href={`/admin/voices?language=${encodeURIComponent(l)}`} className={`rounded border px-2 py-1 ${l === language ? "bg-accent" : ""}`}>
            {LANGUAGE_LABELS[l] ?? l}: {counts[l]?.tagged ?? 0} tagged / {counts[l]?.total ?? 0}
          </Link>
        ))}
        <Button size="sm" variant="outline" disabled={busy} onClick={sync} className="ml-auto">
          Sync vendors
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={samples}>
          Generate missing samples
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">A voice counts as tagged when gender, age band and three more axes are set. Target: 10–20 good voices per launch language.</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-foreground text-left text-xs">
              <th className="p-1">Voice</th>
              {Object.keys(ENUMS).map((k) => (
                <th key={k} className="p-1">
                  {k.replace("_", " ")}
                </th>
              ))}
              {SCALES.map((k) => (
                <th key={k} className="p-1">
                  {k} (1–5)
                </th>
              ))}
              <th className="p-1">Active</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.id} className="border-t">
                <td className="p-1 whitespace-nowrap">
                  {v.sample_key && (
                    <Button size="sm" variant="ghost" onClick={() => play(v)}>
                      <Play className="size-3.5" />
                    </Button>
                  )}
                  {v.display_name}
                </td>
                {(Object.keys(ENUMS) as (keyof typeof ENUMS)[]).map((k) => (
                  <td key={k} className="p-1">
                    <select className="rounded border bg-transparent px-1 py-0.5" value={(v.attributes[k] as string | undefined) ?? ""} onChange={(e) => save(v, { [k]: e.target.value || undefined })}>
                      <option value="">—</option>
                      {ENUMS[k].map((o) => (
                        <option key={o} value={o}>
                          {o.replace("_", " ")}
                        </option>
                      ))}
                    </select>
                  </td>
                ))}
                {SCALES.map((k) => (
                  <td key={k} className="p-1">
                    <select className="rounded border bg-transparent px-1 py-0.5" value={v.attributes[k] ?? ""} onChange={(e) => save(v, { [k]: e.target.value ? Number(e.target.value) : undefined })}>
                      <option value="">—</option>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </td>
                ))}
                <td className="p-1">
                  <input type="checkbox" checked={v.active} onChange={(e) => save(v, null, e.target.checked)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
