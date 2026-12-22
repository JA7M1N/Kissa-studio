import { pageContext } from "@/lib/server/page";
import { listAudit } from "@/lib/server/compliance";
import { Forbidden } from "@/components/app/forbidden";
import { AuditViewer } from "./audit-viewer";

export default async function AuditPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ action?: string; actor?: string; from?: string; to?: string }>;
}) {
  const { slug } = await params;
  const f = await searchParams;
  const { workspace, member, forbidden } = await pageContext(slug, "view_audit");
  if (forbidden) return <Forbidden what="the audit log" />;
  const rows = await listAudit(
    { workspaceId: workspace.id, userId: member.user_id, role: member.role },
    f,
  );
  return <AuditViewer slug={slug} filter={f} rows={JSON.parse(JSON.stringify(rows))} />;
}
