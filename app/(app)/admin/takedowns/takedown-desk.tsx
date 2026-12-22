"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/client-api";
import { slaState, TAKEDOWN_REASON_LABELS } from "@/lib/compliance";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

type Row = {
  id: string;
  reason: string;
  status: "open" | "actioned" | "rejected";
  complainant_name: string;
  complainant_email: string;
  asset_ref: string | null;
  description: string | null;
  evidence_url: string | null;
  received_at: string;
  sla_due_at: string;
  actioned_at: string | null;
  decision_reason: string | null;
  notes: string | null;
  source: string;
  asset_id: string | null;
  asset: { id: string; mime: string; disabled_at: string | null } | null;
};

function Countdown({ due }: { due: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  const s = slaState(new Date(due), now);
  const label = s.overdue
    ? `${-s.minutes_left} min overdue`
    : `${Math.floor(s.minutes_left / 60)}h ${s.minutes_left % 60}m left`;
  return <Badge variant={s.overdue || s.escalate ? "destructive" : "outline"}>{label}</Badge>;
}

export function TakedownDesk({ initial }: { initial: Row[] }) {
  const [rows, setRows] = useState(initial);
  const [assetInput, setAssetInput] = useState<Record<string, string>>({});
  const reload = async () =>
    setRows((await apiFetch<{ takedowns: Row[] }>("/api/admin/takedowns")).takedowns);

  async function act(id: string, body: Record<string, unknown>) {
    try {
      await apiFetch(`/api/admin/takedowns/${id}`, { method: "POST", body: JSON.stringify(body) });
      toast.success("Done");
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-6">
      <h1 className="text-2xl font-semibold">Takedown requests</h1>
      <p className="text-sm text-muted-foreground">
        Open requests first, by deadline. Non-consensual deepfakes must be actioned within 2 hours
        of receipt.
      </p>
      {!rows.length && <p className="text-sm">No requests.</p>}
      {rows.map((r) => (
        <Card key={r.id} id={r.id}>
          <CardHeader className="pb-2">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              {TAKEDOWN_REASON_LABELS[r.reason as keyof typeof TAKEDOWN_REASON_LABELS] ?? r.reason}
              <Badge variant="secondary">{r.status}</Badge>
              {r.status === "open" ? (
                <Countdown due={r.sla_due_at} />
              ) : (
                r.actioned_at && (
                  <span className="text-xs text-muted-foreground">
                    actioned {new Date(r.actioned_at).toLocaleString()}
                  </span>
                )
              )}
              <span className="ml-auto text-xs font-normal text-muted-foreground">
                received {new Date(r.received_at).toLocaleString()} via {r.source}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>
              From {r.complainant_name} &lt;{r.complainant_email}&gt;
            </p>
            {r.asset_ref && <p className="break-all">Content: {r.asset_ref}</p>}
            {r.description && <p className="whitespace-pre-wrap">{r.description}</p>}
            {r.evidence_url && (
              <p className="break-all">
                Evidence:{" "}
                <a
                  className="underline"
                  href={r.evidence_url}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  {r.evidence_url}
                </a>
              </p>
            )}
            {r.asset && (
              <p>
                Linked asset {r.asset.id}{" "}
                {r.asset.disabled_at ? <Badge variant="destructive">disabled</Badge> : null}
              </p>
            )}
            {r.decision_reason && <p>Decision: {r.decision_reason}</p>}
            {r.notes && (
              <pre className="whitespace-pre-wrap rounded bg-muted p-2 text-xs">{r.notes}</pre>
            )}
            {r.status === "open" && (
              <div className="flex flex-wrap items-center gap-2 pt-2">
                {!r.asset_id && (
                  <Input
                    className="w-80"
                    placeholder="Asset id to disable"
                    value={assetInput[r.id] ?? ""}
                    onChange={(e) =>
                      setAssetInput({ ...assetInput, [r.id]: e.target.value.trim() })
                    }
                  />
                )}
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={!r.asset_id && !assetInput[r.id]}
                  onClick={() =>
                    act(r.id, { action: "disable", asset_id: r.asset_id ?? assetInput[r.id] })
                  }
                >
                  Disable asset
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const reason = prompt("Why is this request rejected?");
                    if (reason) void act(r.id, { action: "reject", reason });
                  }}
                >
                  Reject
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const note = prompt("Note");
                    if (note) void act(r.id, { action: "note", note });
                  }}
                >
                  Add note
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
