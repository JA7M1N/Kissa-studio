import { handler } from "@/lib/server/api";
import { workspaceContext } from "@/lib/server/authz";
import { episodesTable } from "@/lib/server/scripts";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { workspace } = await workspaceContext(slug);
  const { rows } = await episodesTable(workspace.id, id);
  return Response.json({ episodes: rows });
});
