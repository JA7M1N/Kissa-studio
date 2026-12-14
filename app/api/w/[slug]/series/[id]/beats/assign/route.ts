import { handler, readJson } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { assignEpisodes } from "@/lib/server/beats";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  const n = await assignEpisodes({ userId: user.id }, workspace.id, id, await readJson(req));
  return Response.json({ updated: n });
});
