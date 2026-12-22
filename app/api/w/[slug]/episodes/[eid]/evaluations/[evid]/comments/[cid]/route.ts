import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { actOnLineComment } from "@/lib/server/eval";

type Ctx = { params: Promise<{ slug: string; eid: string; evid: string; cid: string }> };

/** {action: "accept" | "dismiss"}. Accept applies the suggestion as a new mixed version. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, eid, evid, cid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json(await actOnLineComment(actor, eid, evid, cid, await readJson(req)));
});
