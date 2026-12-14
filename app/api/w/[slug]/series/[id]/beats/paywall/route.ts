import { handler, readJson } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { setPaywall } from "@/lib/server/beats";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const PATCH = handler<Ctx>(async (req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  return Response.json({ paywall_episode: await setPaywall({ userId: user.id }, workspace.id, id, await readJson(req)) });
});
