import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { addComment, listComments } from "@/lib/server/editor";

type Ctx = { params: Promise<{ slug: string; eid: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ comments: await listComments(actor.workspaceId, eid) });
});

export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  const c = await addComment(actor, eid, await readJson(req));
  return Response.json({ comment: c }, { status: 201 });
});
