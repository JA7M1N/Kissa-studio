import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type Row = {
  id: string;
  created_at: string;
  actor_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  payload: unknown;
};

/** Server-rendered audit log: filters are a GET form, CSV uses the same filters. */
export function AuditViewer({
  slug,
  filter,
  rows,
}: {
  slug: string;
  filter: Record<string, string | undefined>;
  rows: Row[];
}) {
  const qs = new URLSearchParams(
    Object.entries(filter).filter((e): e is [string, string] => !!e[1]),
  );
  qs.set("format", "csv");
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Audit log</h1>
      <form className="flex flex-wrap items-end gap-2 text-sm" method="get">
        <label className="space-y-1">
          <span className="block text-xs text-muted-foreground">Action starts with</span>
          <Input
            name="action"
            defaultValue={filter.action}
            placeholder="consent., takedown., dub."
            className="w-48"
          />
        </label>
        <label className="space-y-1">
          <span className="block text-xs text-muted-foreground">Actor (user id)</span>
          <Input name="actor" defaultValue={filter.actor} className="w-72" />
        </label>
        <label className="space-y-1">
          <span className="block text-xs text-muted-foreground">From</span>
          <Input type="date" name="from" defaultValue={filter.from} />
        </label>
        <label className="space-y-1">
          <span className="block text-xs text-muted-foreground">To</span>
          <Input type="date" name="to" defaultValue={filter.to} />
        </label>
        <Button type="submit" size="sm">
          Filter
        </Button>
        <Button asChild size="sm" variant="outline">
          <a href={`/api/w/${slug}/audit?${qs}`}>Export CSV</a>
        </Button>
      </form>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>When (UTC)</TableHead>
            <TableHead>Action</TableHead>
            <TableHead>Actor</TableHead>
            <TableHead>Target</TableHead>
            <TableHead>Details</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="whitespace-nowrap text-xs">
                {r.created_at.replace("T", " ").slice(0, 19)}
              </TableCell>
              <TableCell className="font-mono text-xs">{r.action}</TableCell>
              <TableCell className="font-mono text-xs">
                {r.actor_id?.slice(0, 8) ?? "system"}
              </TableCell>
              <TableCell className="text-xs">
                {r.target_type ? `${r.target_type} ${r.target_id?.slice(0, 8)}` : ""}
              </TableCell>
              <TableCell className="max-w-md truncate font-mono text-xs">
                {JSON.stringify(r.payload)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {rows.length === 200 && (
        <p className="text-xs text-muted-foreground">
          Showing the latest 200. Narrow the filters or export CSV for more.
        </p>
      )}
    </div>
  );
}
