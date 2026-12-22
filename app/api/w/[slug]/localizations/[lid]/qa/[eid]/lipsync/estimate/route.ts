import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { db } from "@/lib/server/db";
import { dubbedVideo, estimateFor } from "@/lib/server/lipsync";

type Ctx = { params: Promise<{ slug: string; lid: string; eid: string }> };

export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, lid, eid } = await params;
  const { actor } = await actorFor(slug);
  const { video } = await dubbedVideo(db(), actor.workspaceId, lid, eid);
  const fps = (video.metadata as { fps?: number }).fps ?? 25;
  return Response.json(await estimateFor(await readJson(req), video.duration_ms ?? 0, fps));
});
