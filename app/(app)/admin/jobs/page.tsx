import { jobHealth } from "@/lib/server/admin";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { RetryButton } from "./retry-button";

const secs = (ms: number | null) => (ms == null ? "—" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

export default async function JobsPage() {
  const h = await jobHealth();
  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold">Job health</h1>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Queue</TableHead>
            <TableHead className="text-right">Waiting</TableHead>
            <TableHead className="text-right">Running</TableHead>
            <TableHead className="text-right">Done (24 h)</TableHead>
            <TableHead className="text-right">Failed (24 h)</TableHead>
            <TableHead className="text-right">Avg duration (24 h)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {h.queues.map((q) => (
            <TableRow key={q.name} className="tabular-nums">
              <TableCell className="font-mono text-xs">{q.name}</TableCell>
              <TableCell className="text-right">{q.queued}</TableCell>
              <TableCell className="text-right">{q.active}</TableCell>
              <TableCell className="text-right">{q.completed_24h}</TableCell>
              <TableCell className={`text-right ${q.failed_24h ? "text-destructive" : ""}`}>{q.failed_24h}</TableCell>
              <TableCell className="text-right">{secs(q.avg_ms_24h)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Failed jobs ({h.failed.length})</h2>
        <Table>
          <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Queue</TableHead><TableHead>Error</TableHead><TableHead className="text-right">Retries</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>
            {h.failed.map((f) => (
              <TableRow key={f.id}>
                <TableCell className="text-xs">{f.failed_at ? new Date(f.failed_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "—"}</TableCell>
                <TableCell className="font-mono text-xs">{f.name}</TableCell>
                <TableCell className="max-w-md truncate text-xs" title={f.error}>{f.error}</TableCell>
                <TableCell className="text-right">{f.retry_count}</TableCell>
                <TableCell><RetryButton name={f.name} id={f.id} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
    </div>
  );
}
