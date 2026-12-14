import { handler, readJson } from "@/lib/server/api";
import { requireUser } from "@/lib/server/authz";
import { createWorkspace, listWorkspacesForUser } from "@/lib/server/workspaces";

export const GET = handler(async () => {
  const user = await requireUser();
  return Response.json({ workspaces: await listWorkspacesForUser(user.id) });
});

export const POST = handler(async (req) => {
  const user = await requireUser();
  const ws = await createWorkspace({ userId: user.id }, await readJson(req));
  return Response.json({ workspace: { id: ws.id, slug: ws.slug, name: ws.name } }, { status: 201 });
});
