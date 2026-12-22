import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { exportDownloadUrl } from "@/lib/server/exports";

type Ctx = { params: Promise<{ slug: string; aid: string }> };

/** Signed URL (1 hour) for a workspace export. */
export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, aid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ url: await exportDownloadUrl(actor.workspaceId, aid) });
});
