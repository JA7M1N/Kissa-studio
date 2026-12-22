import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { startDubbing } from "@/lib/server/dub";

type Ctx = { params: Promise<{ slug: string; lid: string }> };

/** {episode_ids?, takes?, gap_ms?, slack_ms?} -> one 'dub.episode' job per episode. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, lid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json(await startDubbing(actor, lid, await readJson(req)), { status: 202 });
});
