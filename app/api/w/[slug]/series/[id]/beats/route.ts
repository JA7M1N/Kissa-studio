import { handler } from "@/lib/server/api";
import { workspaceContext } from "@/lib/server/authz";
import { beatPlanner } from "@/lib/server/beats";

type Ctx = { params: Promise<{ slug: string; id: string }> };

/** Planner read model: episodes with beats, scores and deterministic rule results. */
export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { workspace } = await workspaceContext(slug);
  const p = await beatPlanner(workspace.id, id);
  return Response.json({ episodes: p.episodes, rules: p.rules, format: p.series.format });
});
