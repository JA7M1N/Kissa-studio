import { z } from "zod";
import { handler, readJson } from "@/lib/server/api";
import { workspaceContext } from "@/lib/server/authz";
import { CLIENT_EVENTS, track } from "@/lib/server/analytics";

type Ctx = { params: Promise<{ slug: string }> };

/** UI-only product events (allowlisted), recorded server-side with workspace grouping. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { user, workspace } = await workspaceContext(slug);
  const input = z.object({ event: z.enum(CLIENT_EVENTS), props: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional() }).parse(await readJson(req));
  track(input.event, { userId: user.id, workspaceId: workspace.id, props: input.props });
  return new Response(null, { status: 204 });
});
