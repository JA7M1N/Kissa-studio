import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { assetDownloadUrl } from "@/lib/server/compliance";

type Ctx = { params: Promise<{ slug: string; aid: string }> };

/** Short-lived signed URL redirect; 410 Gone once an asset was disabled by a takedown. */
export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, aid } = await params;
  const { actor } = await actorFor(slug);
  return Response.redirect(await assetDownloadUrl(actor.workspaceId, aid), 302);
});
