import { handler } from "@/lib/server/api";
import { adminApiContext } from "@/lib/server/authz";
import { restoreWorkspace } from "@/lib/server/workspace-lifecycle";

type Ctx = { params: Promise<{ id: string }> };

/** Platform staff: undo a workspace deletion within its 30 days. */
export const POST = handler<Ctx>(async (_req, { params }) => {
  const { id } = await params;
  const admin = await adminApiContext();
  return Response.json(await restoreWorkspace(id, admin.userId));
});
