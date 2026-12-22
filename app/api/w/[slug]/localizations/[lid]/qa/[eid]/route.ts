import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { qaData } from "@/lib/server/dub";

type Ctx = { params: Promise<{ slug: string; lid: string; eid: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, lid, eid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json(await qaData(actor.workspaceId, lid, eid));
});
