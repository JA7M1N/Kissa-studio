import { handler } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { revokeInvite } from "@/lib/server/workspaces";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const DELETE = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "manage_members");
  await revokeInvite({ userId: user.id }, workspace.id, id);
  return new Response(null, { status: 204 });
});
