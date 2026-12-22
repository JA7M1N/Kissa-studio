import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { lipsyncState, startLipsync } from "@/lib/server/lipsync";

type Ctx = { params: Promise<{ slug: string; lid: string; eid: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, lid, eid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ job: await lipsyncState(actor.workspaceId, lid, eid) });
});

export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, lid, eid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json(await startLipsync(actor, lid, eid, await readJson(req)), { status: 202 });
});
