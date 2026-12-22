import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { enqueue } from "@/lib/server/jobs";
import { listLocalizations, startLocalization } from "@/lib/server/localization";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ localizations: await listLocalizations(actor.workspaceId, id) });
});

/** {target_language} -> localization + one 'loc.translate' job per approved episode. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, id } = await params;
  const { actor } = await actorFor(slug);
  const { localization, episode_ids } = await startLocalization(actor, id, await readJson(req));
  const jobIds: string[] = [];
  for (const episodeId of episode_ids) {
    jobIds.push(
      await enqueue(
        "loc.translate",
        { workspaceId: actor.workspaceId, userId: actor.userId, localizationId: localization.id, episodeId },
        { dedupeKey: `loc:${localization.id}:${episodeId}`, retryLimit: 2 },
      ),
    );
  }
  return Response.json({ localization, job_ids: jobIds }, { status: 202 });
});
