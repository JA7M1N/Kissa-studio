import { handler } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { deletePlatformProfile } from "@/lib/server/onboarding";

type Ctx = { params: Promise<{ slug: string; pid: string }> };

export const DELETE = handler<Ctx>(async (_req, { params }) => {
  const { slug, pid } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  await deletePlatformProfile({ userId: user.id }, workspace.id, pid);
  return Response.json({ ok: true });
});
