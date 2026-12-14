import { handler, readJson } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { env } from "@/lib/server/env";
import { sendInviteEmail } from "@/lib/server/email";
import { createInvite, listPendingInvites } from "@/lib/server/workspaces";

type Ctx = { params: Promise<{ slug: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { workspace } = await workspaceContextWith((await params).slug, "manage_members");
  const invites = await listPendingInvites(workspace.id);
  return Response.json({
    invites: invites.map(({ token: _t, ...rest }) => rest),
  });
});

export const POST = handler<Ctx>(async (req, { params }) => {
  const { user, workspace } = await workspaceContextWith((await params).slug, "manage_members");
  const inv = await createInvite({ userId: user.id }, workspace.id, await readJson(req));
  const link = `${env().APP_URL}/invite/${inv.token}`;
  const emailed = await sendInviteEmail({ to: inv.email, workspaceName: workspace.name, link, role: inv.role });
  return Response.json(
    { invite: { id: inv.id, email: inv.email, role: inv.role, expires_at: inv.expires_at }, emailed, link },
    { status: 201 },
  );
});
