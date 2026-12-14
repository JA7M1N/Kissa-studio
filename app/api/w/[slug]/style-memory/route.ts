import { handler } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { listStyleLibrary } from "@/lib/server/style";

type Ctx = { params: Promise<{ slug: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug } = await params;
  const { workspace } = await workspaceContextWith(slug, "manage_style_memory");
  return Response.json(await listStyleLibrary(workspace.id));
});
