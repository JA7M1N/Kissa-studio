import { adminPageContext } from "@/lib/server/authz";
import { impersonateWorkspace } from "@/lib/server/admin";
import { FLAGS } from "@/lib/flags";
import { formatInr } from "@/lib/billing/plans";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { WorkspaceControls } from "./workspace-controls";
import { RestoreButton } from "./restore-button";

export default async function AdminWorkspace({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const admin = await adminPageContext(`/admin/workspaces/${id}`);
  const v = await impersonateWorkspace(admin, id);
  const ws = v.workspace;
  return (
    <div className="space-y-6">
      <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        Read-only view. This visit is recorded in the workspace&apos;s audit log.
      </div>
      {ws.deleted_at && (
        <div className="flex items-center justify-between rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
          <span>Deleted by the owner on {ws.deleted_at.toLocaleDateString("en-IN")}. Permanently purged on {ws.purge_after?.toLocaleDateString("en-IN")}.</span>
          <RestoreButton id={ws.id} />
        </div>
      )}
      <div>
        <h1 className="text-2xl font-semibold">{ws.name}</h1>
        <p className="text-sm text-muted-foreground">
          /{ws.slug} · <Badge variant="secondary">{ws.plan}</Badge> · balance {(ws.credit_balance_ms / 60_000).toFixed(1)} min · created {ws.created_at.toLocaleDateString("en-IN")}
        </p>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Members ({v.members.length})</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm">
              {v.members.map((m) => <li key={m.id}>{m.email ?? "(no email)"} <span className="text-muted-foreground">· {m.role}</span></li>)}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Series ({v.series.length})</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm">
              {v.series.map((s) => <li key={s.id}>{s.title ?? s.concept?.slice(0, 60) ?? "Untitled"} <span className="text-muted-foreground">· {s.language} · {s.status}</span></li>)}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Credit ledger</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm tabular-nums">
              {v.ledger.map((l) => (
                <li key={l.id} className="flex gap-2">
                  <span className="w-24 text-muted-foreground">{l.created_at.toLocaleDateString("en-IN")}</span>
                  <span className="w-24">{l.reason}</span>
                  <span className={`w-20 text-right ${l.delta_ms < 0 ? "text-destructive" : "text-emerald-700"}`}>{(l.delta_ms / 60_000).toFixed(2)}</span>
                  <span className="truncate text-muted-foreground">{l.note ?? l.ref ?? ""}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Recent activity</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm">
              {v.audit.map((a, i) => <li key={i}><span className="text-muted-foreground">{a.created_at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</span> {a.action}</li>)}
            </ul>
          </CardContent>
        </Card>
      </div>
      <WorkspaceControls
        workspaceId={ws.id}
        flags={Object.fromEntries(FLAGS.map((f) => [f, ws.settings.flags?.[f] === true]))}
        routing={JSON.stringify(ws.settings.routing ?? {}, null, 2)}
        budget={formatInr(ws.settings.monthly_llm_budget_paise ?? 0)}
      />
    </div>
  );
}
