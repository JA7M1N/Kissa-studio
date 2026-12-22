import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { completeUpload } from "@/lib/server/dub";

type Ctx = { params: Promise<{ slug: string; aid: string }> };

export const POST = handler<Ctx>(async (_req, { params }) => {
  const { slug, aid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json(await completeUpload(actor, aid));
});
