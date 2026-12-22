import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { startDeliveryPackage } from "@/lib/server/compliance";

type Ctx = { params: Promise<{ slug: string; lid: string }> };

/** Delivery ZIP for one language (needs the AI-content declaration). */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, lid } = await params;
  const { actor } = await actorFor(slug);
  return Response.json(await startDeliveryPackage(actor, lid, await readJson(req)), { status: 202 });
});
