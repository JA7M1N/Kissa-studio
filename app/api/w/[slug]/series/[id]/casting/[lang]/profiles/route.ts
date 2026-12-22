import { can } from "@/lib/authz";
import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { AppError } from "@/lib/server/errors";
import { enqueue } from "@/lib/server/jobs";
import { getSeries } from "@/lib/server/series";

type Ctx = { params: Promise<{ slug: string; id: string }> };

/** Work out voice profiles for characters that don't have one -> job 'voice.profiles'. */
export const POST = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { actor } = await actorFor(slug);
  if (!can({ role: actor.role }, "localize")) throw new AppError("FORBIDDEN", "You can't cast voices");
  const s = await getSeries(actor.workspaceId, id);
  const jobId = await enqueue("voice.profiles", { workspaceId: actor.workspaceId, userId: actor.userId, seriesId: s.id }, { dedupeKey: `voice-profiles:${s.id}`, retryLimit: 2 });
  return Response.json({ job_id: jobId }, { status: 202 });
});
