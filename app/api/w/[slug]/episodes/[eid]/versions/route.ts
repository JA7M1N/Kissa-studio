import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { listVersions, saveHumanVersion } from "@/lib/server/editor";

type Ctx = { params: Promise<{ slug: string; eid: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ versions: await listVersions(actor.workspaceId, eid) });
});

/** "Save version" from the editor. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  const v = await saveHumanVersion(actor, eid, await readJson(req));
  return Response.json({ version: { id: v.id, version_no: v.version_no, ai_share_pct: v.ai_share_pct, source: v.source } }, { status: 201 });
});
