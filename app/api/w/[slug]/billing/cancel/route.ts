import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { cancelSubscription } from "@/lib/server/billing";

type Ctx = { params: Promise<{ slug: string }> };

export const POST = handler<Ctx>(async (_req, { params }) => {
  const { actor } = await actorFor((await params).slug);
  return Response.json(await cancelSubscription(actor));
});
