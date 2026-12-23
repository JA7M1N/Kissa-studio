import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { rewriteSelection } from "@/lib/server/editor";
import { gateway } from "@/lib/server/llm";
import { assertAiRateLimit } from "@/lib/server/rate-limit";

type Ctx = { params: Promise<{ slug: string; eid: string }> };

/** AI action on a selection. Returns a suggestion only; nothing is saved. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, eid } = await params;
  const { actor } = await actorFor(slug);
  await assertAiRateLimit({ userId: actor.userId, workspaceId: actor.workspaceId });
  return Response.json(await rewriteSelection(actor, eid, await readJson(req), { gateway: gateway() }));
});
