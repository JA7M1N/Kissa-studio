import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { transition } from "@/lib/server/editor";

type Ctx = { params: Promise<{ slug: string; eid: string }> };

/** submit | approve | request_changes | reopen */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json(await transition(actor, eid, await readJson(req)));
});
