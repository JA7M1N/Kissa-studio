import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { approveDub } from "@/lib/server/dub";

type Ctx = { params: Promise<{ slug: string; lid: string; eid: string }> };

export const POST = handler<Ctx>(async (_req, { params }) => {
  const { slug, lid, eid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json(await approveDub(actor, lid, eid));
});
