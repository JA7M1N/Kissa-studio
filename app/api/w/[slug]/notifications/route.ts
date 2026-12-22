import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { listNotifications, markNotificationsRead } from "@/lib/server/editor";

type Ctx = { params: Promise<{ slug: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ notifications: await listNotifications(actor.workspaceId, actor.userId) });
});

/** Mark read: {ids:[...]} or {all:true}. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { actor } = await actorFor(slug);
  await markNotificationsRead(actor.workspaceId, actor.userId, await readJson(req));
  return new Response(null, { status: 204 });
});
