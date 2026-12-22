import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { revokeReviewLink } from "@/lib/server/editor";

type Ctx = { params: Promise<{ slug: string; id: string; lid: string }> };

export const DELETE = handler<Ctx>(async (_req, { params }) => {
  const { slug, id, lid } = await params;
  const { actor } = await actorFor(slug);
  await revokeReviewLink(actor, id, lid);
  return new Response(null, { status: 204 });
});
