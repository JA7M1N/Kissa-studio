import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { voiceSampleUrl } from "@/lib/server/voices";

type Ctx = { params: Promise<{ slug: string; vid: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, vid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ url: await voiceSampleUrl(actor.workspaceId, vid) });
});
