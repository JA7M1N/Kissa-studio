import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { getVersion, labelVersion } from "@/lib/server/editor";

type Ctx = { params: Promise<{ slug: string; eid: string; vid: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, eid, vid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ version: await getVersion(actor.workspaceId, eid, vid) });
});

/** Label a milestone version. */
export const PATCH = handler<Ctx>(async (req, { params }) => {
  const { slug, eid, vid } = await params;
  const { actor } = await actorFor(slug);
  await labelVersion(actor, eid, vid, await readJson(req));
  return new Response(null, { status: 204 });
});
