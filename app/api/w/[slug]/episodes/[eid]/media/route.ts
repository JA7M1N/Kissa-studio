import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { createUpload, episodeSources } from "@/lib/server/dub";

type Ctx = { params: Promise<{ slug: string; eid: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  const src = await episodeSources(actor.workspaceId, eid);
  return Response.json({ sources: Object.fromEntries(Object.entries(src).map(([k, v]) => [k, { id: v!.id, duration_ms: v!.duration_ms, filename: (v!.metadata as { filename?: string }).filename }])) });
});

/** {role, mime, bytes, filename} -> {asset_id, url} for a presigned PUT; then POST /assets/:id/complete. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json(await createUpload(actor, eid, await readJson(req)), { status: 201 });
});
