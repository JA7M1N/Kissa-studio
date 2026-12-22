import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { auditCsv, listAudit } from "@/lib/server/compliance";

type Ctx = { params: Promise<{ slug: string }> };

/** Audit log with filters (?action=&actor=&from=&to=); ?format=csv downloads it. */
export const GET = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { actor } = await actorFor(slug);
  const q = new URL(req.url).searchParams;
  const csv = q.get("format") === "csv";
  const rows = await listAudit(actor, { action: q.get("action") ?? undefined, actor: q.get("actor") ?? undefined, from: q.get("from") ?? undefined, to: q.get("to") ?? undefined, limit: csv ? 10_000 : 200 });
  if (!csv) return Response.json({ rows });
  return new Response(auditCsv(rows), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="audit_${slug}.csv"` } });
});
