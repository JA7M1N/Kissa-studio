import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { resolveComment } from "@/lib/server/editor";

type Ctx = { params: Promise<{ slug: string; eid: string; cid: string }> };

/** Resolve or reopen a comment thread. */
export const PATCH = handler<Ctx>(async (req, { params }) => {
  const { slug, eid, cid } = await params;
  const { actor } = await actorFor(slug);
  await resolveComment(actor, eid, cid, await readJson(req));
  return new Response(null, { status: 204 });
});
