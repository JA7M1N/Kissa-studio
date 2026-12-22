import { can } from "@/lib/authz";
import { episodeRef } from "@/lib/schemas/loc";
import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { AppError } from "@/lib/server/errors";
import { enqueue } from "@/lib/server/jobs";

type Ctx = { params: Promise<{ slug: string; lid: string }> };

/** {episode_id}: (re)translate the draft and flagged lines of one episode. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, lid } = await params;
  const { actor } = await actorFor(slug);
  if (!can({ role: actor.role }, "localize")) throw new AppError("FORBIDDEN", "You can't translate");
  const { episode_id } = episodeRef.parse(await readJson(req));
  const jobId = await enqueue("loc.translate", { workspaceId: actor.workspaceId, userId: actor.userId, localizationId: lid, episodeId: episode_id }, { retryLimit: 2 });
  return Response.json({ job_id: jobId }, { status: 202 });
});
