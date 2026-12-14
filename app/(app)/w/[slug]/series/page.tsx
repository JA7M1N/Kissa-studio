import Link from "next/link";
import { pageContext } from "@/lib/server/page";
import { listSeries, seriesDisplayTitle } from "@/lib/server/series";
import { can } from "@/lib/authz";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import { genreLabel } from "@/lib/tropes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export default async function SeriesListPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { workspace, member } = await pageContext(slug);
  const rows = await listSeries(workspace.id);
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Series</h1>
        {can(member, "edit_bible") && (
          <Button asChild>
            <Link href={`/w/${slug}/series/new`}>New series</Link>
          </Button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No series yet. Start one from a concept in any language.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Title</TableHead>
              <TableHead>Language</TableHead>
              <TableHead>Genre</TableHead>
              <TableHead className="text-right">Episodes (planned / approved)</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((s) => (
              <TableRow key={s.id}>
                <TableCell>
                  <Link className="font-medium hover:underline" href={`/w/${slug}/series/${s.id}/bible`}>
                    {seriesDisplayTitle(s)}
                  </Link>
                </TableCell>
                <TableCell>{LANGUAGE_LABELS[s.language] ?? s.language}</TableCell>
                <TableCell>{genreLabel(s.genre)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {s.planned} / {s.approved}
                </TableCell>
                <TableCell>
                  <Badge variant="secondary">{s.status}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
