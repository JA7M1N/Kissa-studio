import { handler, readJson } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { reorderEpisodes } from "@/lib/server/beats";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  const n = await reorderEpisodes({ userId: user.id }, workspace.id, id, await readJson(req));
  return Response.json({ episodes: n });
});
