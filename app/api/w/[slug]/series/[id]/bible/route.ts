import { handler, readJson } from "@/lib/server/api";
import { workspaceContext, workspaceContextWith } from "@/lib/server/authz";
import { getBible, patchBible } from "@/lib/server/bible";
import { getSeries } from "@/lib/server/series";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { workspace } = await workspaceContext(slug);
  await getSeries(workspace.id, id);
  return Response.json({ bible: await getBible(id) });
});

export const PATCH = handler<Ctx>(async (req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  const bible = await patchBible({ userId: user.id }, workspace.id, id, await readJson(req));
  return Response.json({ bible });
});
