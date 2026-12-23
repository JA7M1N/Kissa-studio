import Link from "next/link";
import { listWorkspacesAdmin } from "@/lib/server/admin";
import { formatInr } from "@/lib/billing/plans";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const min = (ms: number) => (Number(ms) / 60_000).toFixed(1);

export default async function AdminHome() {
  const ws = await listWorkspacesAdmin();
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Workspaces ({ws.length})</h1>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Workspace</TableHead>
            <TableHead>Plan</TableHead>
            <TableHead className="text-right">Seats</TableHead>
            <TableHead className="text-right">Series</TableHead>
            <TableHead className="text-right">Balance (min)</TableHead>
            <TableHead className="text-right">Used this month (credit-min)</TableHead>
            <TableHead className="text-right">AI cost this month</TableHead>
            <TableHead>Created</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {ws.map((w) => (
            <TableRow key={w.id}>
              <TableCell>
                <Link className="font-medium underline-offset-4 hover:underline" href={`/admin/workspaces/${w.id}`}>{w.name}</Link>
                <div className="text-xs text-muted-foreground">/{w.slug}</div>
              </TableCell>
              <TableCell>{w.plan}{w.plan === "trial" && w.trial_ends_at ? ` (ends ${new Date(w.trial_ends_at).toLocaleDateString("en-IN")})` : ""}</TableCell>
              <TableCell className="text-right tabular-nums">{w.seats}</TableCell>
              <TableCell className="text-right tabular-nums">{w.series}</TableCell>
              <TableCell className="text-right tabular-nums">{min(w.balance_ms)}</TableCell>
              <TableCell className="text-right tabular-nums">{min(w.usage_ms_mtd)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatInr(Number(w.llm_paise_mtd) + Number(w.tts_paise_mtd))}</TableCell>
              <TableCell className="text-xs">{new Date(w.created_at).toLocaleDateString("en-IN")}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
