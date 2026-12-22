import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { acquireLock, lockState, releaseLock } from "@/lib/server/editor";

type Ctx = { params: Promise<{ slug: string; eid: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json(await lockState(actor.workspaceId, eid));
});

/** Acquire or refresh the soft edit lock ({takeover:true} to take it from someone else). */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  const body = await req.json().catch(() => ({}));
  return Response.json(await acquireLock(actor, eid, body));
});

export const DELETE = handler<Ctx>(async (_req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  await releaseLock(actor, eid);
  return new Response(null, { status: 204 });
});
