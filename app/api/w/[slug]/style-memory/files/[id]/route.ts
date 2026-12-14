import { handler } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { storage } from "@/lib/server/storage";
import { deleteStyleFile } from "@/lib/server/style";

type Ctx = { params: Promise<{ slug: string; id: string }> };

/** Delete an uploaded file and every sample made from it. */
export const DELETE = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "manage_style_memory");
  await deleteStyleFile({ userId: user.id }, workspace.id, id, { storage: storage() });
  return new Response(null, { status: 204 });
});
