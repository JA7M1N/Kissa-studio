"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

async function send(url: string, method: string, body: unknown) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) {
    const e = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(e?.error?.message ?? `HTTP ${res.status}`);
  }
  return res.json().catch(() => ({}));
}

export function WorkspaceControls({ workspaceId, flags, routing, budget }: { workspaceId: string; flags: Record<string, boolean>; routing: string; budget: string }) {
  const router = useRouter();
  const [minutes, setMinutes] = useState("");
  const [reason, setReason] = useState("");
  const [routes, setRoutes] = useState(routing);
  const [busy, setBusy] = useState(false);
  const base = `/api/admin/workspaces/${workspaceId}`;

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card>
        <CardHeader>
          <CardTitle>Grant credits</CardTitle>
          <CardDescription>Adds a ledger adjustment with your reason. Audited.</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => send(`${base}/credits`, "POST", { minutes: Number(minutes), reason }), "Credits granted").then(() => {
                setMinutes("");
                setReason("");
              });
            }}
          >
            <div className="space-y-1"><Label htmlFor="gc-min">Minutes</Label><Input id="gc-min" type="number" min={0.1} step={0.1} required value={minutes} onChange={(e) => setMinutes(e.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="gc-reason">Reason</Label><Input id="gc-reason" required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
            <Button type="submit" disabled={busy}>Grant</Button>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Feature flags</CardTitle>
          <CardDescription>settings.flags</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {Object.entries(flags).map(([flag, on]) => (
            <label key={flag} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={on} disabled={busy} onChange={(e) => void run(() => send(`${base}/flags`, "PUT", { flag, enabled: e.target.checked }), `${flag} ${e.target.checked ? "on" : "off"}`)} />
              <code>{flag}</code>
            </label>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Model routing</CardTitle>
          <CardDescription>Per-feature overrides, e.g. {`{"script.draft": [{"provider": "anthropic", "model": "…"}]}`}. LLM budget: {budget}/month.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Label htmlFor="routing" className="sr-only">Routing JSON</Label>
          <Textarea id="routing" className="min-h-40 font-mono text-xs" value={routes} onChange={(e) => setRoutes(e.target.value)} />
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                let parsed: unknown;
                try {
                  parsed = JSON.parse(routes || "{}");
                } catch {
                  throw new Error("Routing must be valid JSON");
                }
                return send(`${base}/routing`, "PUT", { routing: parsed });
              }, "Routing saved")
            }
          >
            Save routing
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
