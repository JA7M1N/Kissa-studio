import { handler, readJson } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { patchBeat } from "@/lib/server/beats";

type Ctx = { params: Promise<{ slug: string; eid: string }> };

/** Save an edited (or accepted) beat. Scores are marked stale until the next re-score. */
export const PATCH = handler<Ctx>(async (req, { params }) => {
  const { slug, eid } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  const ep = await patchBeat({ userId: user.id }, workspace.id, eid, await readJson(req));
  return Response.json({ episode: { id: ep.id, number: ep.number, beat: ep.beat } });
});
