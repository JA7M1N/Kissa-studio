import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { can } from "@/lib/authz";
import { AppError } from "@/lib/server/errors";
import { latestSeriesEvaluation } from "@/lib/server/eval";
import { enqueue } from "@/lib/server/jobs";
import { getSeries } from "@/lib/server/series";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ evaluation: await latestSeriesEvaluation(actor.workspaceId, id) });
});

/** Series health (job 'eval.series'). */
export const POST = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { actor } = await actorFor(slug);
  if (!can({ role: actor.role }, "edit_bible")) throw new AppError("FORBIDDEN", "Only head writers can run a series evaluation");
  const s = await getSeries(actor.workspaceId, id);
  const jobId = await enqueue("eval.series", { workspaceId: actor.workspaceId, userId: actor.userId, seriesId: s.id }, { dedupeKey: `eval-series:${s.id}`, retryLimit: 1 });
  return Response.json({ job_id: jobId }, { status: 202 });
});
