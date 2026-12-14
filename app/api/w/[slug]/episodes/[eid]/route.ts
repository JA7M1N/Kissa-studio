import { handler } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { removeEpisode } from "@/lib/server/beats";

type Ctx = { params: Promise<{ slug: string; eid: string }> };

export const DELETE = handler<Ctx>(async (_req, { params }) => {
  const { slug, eid } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  await removeEpisode({ userId: user.id }, workspace.id, eid);
  return new Response(null, { status: 204 });
});
