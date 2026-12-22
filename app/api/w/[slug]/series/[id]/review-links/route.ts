import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { createReviewLink, listReviewLinks } from "@/lib/server/editor";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ links: await listReviewLinks(actor.workspaceId, id) });
});

/** Create a client review link. The token is shown once. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, id } = await params;
  const { actor } = await actorFor(slug);
  const link = await createReviewLink(actor, id, await readJson(req));
  return Response.json({ ...link, url: new URL(link.path, req.url).toString() }, { status: 201 });
});
