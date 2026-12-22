import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { verifyCheckout } from "@/lib/server/billing";

type Ctx = { params: Promise<{ slug: string }> };

export const POST = handler<Ctx>(async (req, { params }) => {
  const { actor } = await actorFor((await params).slug);
  return Response.json(await verifyCheckout(actor, (await readJson(req)) as Record<string, string>));
});
