import { handler, readJson } from "@/lib/server/api";
import { workspaceContext, workspaceContextWith } from "@/lib/server/authz";
import { createSeries, listSeries } from "@/lib/server/series";

type Ctx = { params: Promise<{ slug: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug } = await params;
  const { workspace } = await workspaceContext(slug);
  return Response.json({ series: await listSeries(workspace.id) });
});

export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  const s = await createSeries({ userId: user.id }, workspace, await readJson(req));
  return Response.json({ series: { id: s.id } }, { status: 201 });
});
