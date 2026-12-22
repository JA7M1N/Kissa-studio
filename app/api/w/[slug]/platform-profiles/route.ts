import { handler, readJson } from "@/lib/server/api";
import { workspaceContext, workspaceContextWith } from "@/lib/server/authz";
import { createPlatformProfile } from "@/lib/server/onboarding";
import { listPlatformProfiles } from "@/lib/server/series";

type Ctx = { params: Promise<{ slug: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug } = await params;
  const { workspace } = await workspaceContext(slug);
  return Response.json({ profiles: await listPlatformProfiles(workspace.id) });
});

export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  const p = await createPlatformProfile({ userId: user.id }, workspace.id, await readJson(req));
  return Response.json({ profile: p }, { status: 201 });
});
