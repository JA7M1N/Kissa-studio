import { handler } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { enqueue } from "@/lib/server/jobs";
import { generateBeatsInput } from "@/lib/schemas/beats";
import { getSeries } from "@/lib/server/series";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  await getSeries(workspace.id, id);
  const { episode_count } = generateBeatsInput.parse(await req.json().catch(() => ({})));
  const jobId = await enqueue(
    "beats.generate",
    { workspaceId: workspace.id, seriesId: id, userId: user.id, episodeCount: episode_count },
    { dedupeKey: `beats:${id}`, retryLimit: 1 },
  );
  return Response.json({ job_id: jobId }, { status: 202 });
});
