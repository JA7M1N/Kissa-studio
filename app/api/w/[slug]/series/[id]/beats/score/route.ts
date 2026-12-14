import { handler } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { enqueue } from "@/lib/server/jobs";
import { getSeries } from "@/lib/server/series";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const POST = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  await getSeries(workspace.id, id);
  const jobId = await enqueue("beats.score", { workspaceId: workspace.id, seriesId: id, userId: user.id }, { dedupeKey: `beats:${id}` });
  return Response.json({ job_id: jobId }, { status: 202 });
});
