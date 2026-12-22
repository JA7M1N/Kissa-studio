import { can } from "@/lib/authz";
import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { episodeInWorkspace } from "@/lib/server/beats";
import { db } from "@/lib/server/db";
import { AppError } from "@/lib/server/errors";
import { latestEpisodeEvaluation } from "@/lib/server/eval";
import { enqueue } from "@/lib/server/jobs";

type Ctx = { params: Promise<{ slug: string; eid: string }> };

/** Latest Script Doctor result for this episode. */
export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ evaluation: await latestEpisodeEvaluation(actor.workspaceId, eid) });
});

/** Run the Script Doctor (job 'eval.episode'). */
export const POST = handler<Ctx>(async (_req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  if (!can({ role: actor.role }, "write_scripts")) throw new AppError("FORBIDDEN", "You can't run the Script Doctor");
  const ep = await episodeInWorkspace(actor.workspaceId, eid, db());
  const jobId = await enqueue("eval.episode", { workspaceId: actor.workspaceId, userId: actor.userId, episodeId: ep.id }, { dedupeKey: `eval:${ep.id}`, retryLimit: 1 });
  return Response.json({ job_id: jobId }, { status: 202 });
});
