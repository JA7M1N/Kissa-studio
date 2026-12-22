import { can } from "@/lib/authz";
import { srtCheckInput, srtExportInput } from "@/lib/schemas/loc";
import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { AppError } from "@/lib/server/errors";
import { enqueue } from "@/lib/server/jobs";
import { defaultTranslator, episodeSubtitles } from "@/lib/server/localization";

type Ctx = { params: Promise<{ slug: string; lid: string }> };

/** Preview + validate one episode's SRT (PUT {episode_id, options}). */
export const PUT = handler<Ctx>(async (req, { params }) => {
  const { slug, lid } = await params;
  const { actor } = await actorFor(slug);
  const { episode_id, options } = srtCheckInput.parse(await readJson(req));
  const sub = await episodeSubtitles(actor.workspaceId, lid, episode_id, options, { translator: options.roman ? await defaultTranslator() : null });
  return Response.json({ srt: sub.srt, errors: sub.errors, missing: sub.missing, cues: sub.cues });
});

/** Export SRT + ASS for episodes as a ZIP -> job 'loc.srt'. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, lid } = await params;
  const { actor } = await actorFor(slug);
  if (!can({ role: actor.role }, "localize")) throw new AppError("FORBIDDEN", "You can't export subtitles");
  const input = srtExportInput.parse(await readJson(req));
  const jobId = await enqueue("loc.srt", { workspaceId: actor.workspaceId, userId: actor.userId, localizationId: lid, episodeIds: input.episode_ids, options: input.options }, { retryLimit: 1 });
  return Response.json({ job_id: jobId }, { status: 202 });
});
