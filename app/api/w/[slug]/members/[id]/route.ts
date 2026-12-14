import { handler, readJson } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { changeMemberRole, removeMember } from "@/lib/server/workspaces";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const PATCH = handler<Ctx>(async (req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "manage_members");
  const m = await changeMemberRole({ userId: user.id }, workspace.id, id, await readJson(req));
  return Response.json({ member: { id: m.id, role: m.role } });
});

export const DELETE = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "manage_members");
  await removeMember({ userId: user.id }, workspace.id, id);
  return new Response(null, { status: 204 });
});
