import { handler } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { loadSampleSeries } from "@/lib/server/onboarding";

type Ctx = { params: Promise<{ slug: string }> };

/** Create the demo Hinglish series from fixtures (no model calls, a few seconds). */
export const POST = handler<Ctx>(async (_req, { params }) => {
  const { slug } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  const r = await loadSampleSeries({ userId: user.id }, workspace);
  return Response.json({ series_id: r.seriesId, created: r.created }, { status: r.created ? 201 : 200 });
});
