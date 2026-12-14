import { handler } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { proposeBeatFix } from "@/lib/server/beats";
import { gateway } from "@/lib/server/llm";

type Ctx = { params: Promise<{ slug: string; eid: string }> };

/** Returns a proposed beat. Nothing is saved until the user accepts it (PATCH .../beat). */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, eid } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  const body = await req.json().catch(() => ({}));
  const proposed = await proposeBeatFix({ workspaceId: workspace.id, userId: user.id }, eid, body, { gateway: gateway() });
  return Response.json({ proposed_beat: proposed });
});
