import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { restoreVersion } from "@/lib/server/editor";

type Ctx = { params: Promise<{ slug: string; eid: string; vid: string }> };

/** Restore creates a new version; history is kept. */
export const POST = handler<Ctx>(async (_req, { params }) => {
  const { slug, eid, vid } = await params;
  const { actor } = await actorFor(slug);
  const v = await restoreVersion(actor, eid, vid);
  return Response.json({ version: { id: v.id, version_no: v.version_no } }, { status: 201 });
});
