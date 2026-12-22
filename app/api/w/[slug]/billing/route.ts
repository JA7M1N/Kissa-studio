import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { billingOverview, updateBillingDetails } from "@/lib/server/billing";
import { AppError } from "@/lib/server/errors";
import { can } from "@/lib/authz";

type Ctx = { params: Promise<{ slug: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { actor } = await actorFor((await params).slug);
  if (!can({ role: actor.role }, "manage_billing")) throw new AppError("FORBIDDEN", "Only owners and admins see billing");
  return Response.json(await billingOverview(actor.workspaceId));
});

export const PATCH = handler<Ctx>(async (req, { params }) => {
  const { actor } = await actorFor((await params).slug);
  return Response.json(await updateBillingDetails(actor, await readJson(req)));
});
