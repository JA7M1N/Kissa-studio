import { episodeRef } from "@/lib/schemas/loc";
import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { approveUnflagged } from "@/lib/server/localization";

type Ctx = { params: Promise<{ slug: string; lid: string }> };

/** {episode_id}: approve every unflagged line of that episode. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, lid } = await params;
  const { actor } = await actorFor(slug);
  const { episode_id } = episodeRef.parse(await readJson(req));
  return Response.json(await approveUnflagged(actor, lid, episode_id));
});
