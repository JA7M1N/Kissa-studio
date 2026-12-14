import { handler } from "@/lib/server/api";
import { requireUser } from "@/lib/server/authz";
import { acceptInvite } from "@/lib/server/workspaces";

type Ctx = { params: Promise<{ token: string }> };

export const POST = handler<Ctx>(async (_req, { params }) => {
  const user = await requireUser();
  const { workspace } = await acceptInvite({ userId: user.id, email: user.email }, (await params).token);
  return Response.json({ workspace: { slug: workspace.slug, name: workspace.name } });
});
