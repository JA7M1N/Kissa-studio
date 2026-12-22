import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { srtToVtt } from "@/lib/server/dub";
import { episodeSubtitles } from "@/lib/server/localization";
import { qaData } from "@/lib/server/dub";

type Ctx = { params: Promise<{ slug: string; lid: string; eid: string }> };

/** WebVTT for the QA player, timed from the latest dub when there is one. */
export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, lid, eid } = await params;
  const { actor } = await actorFor(slug);
  const qa = await qaData(actor.workspaceId, lid, eid);
  const lines = qa.job?.logs.lines;
  const timings = lines ? new Map(lines.map((l) => [l.block_id, { start_ms: l.start_ms, end_ms: l.end_ms }])) : undefined;
  const sub = await episodeSubtitles(actor.workspaceId, lid, eid, {}, { timings });
  return new Response(srtToVtt(sub.srt), { headers: { "Content-Type": "text/vtt; charset=utf-8", "Cache-Control": "no-store" } });
});
