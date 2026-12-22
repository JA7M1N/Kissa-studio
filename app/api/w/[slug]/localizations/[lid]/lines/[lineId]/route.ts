import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { updateLine } from "@/lib/server/localization";

type Ctx = { params: Promise<{ slug: string; lid: string; lineId: string }> };

/** {action: edit|approve|unapprove|note, target_text?, notes?} */
export const PATCH = handler<Ctx>(async (req, { params }) => {
  const { slug, lid, lineId } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ line: await updateLine(actor, lid, lineId, await readJson(req)) });
});
