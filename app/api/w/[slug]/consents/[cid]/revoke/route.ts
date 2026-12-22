import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { enqueue } from "@/lib/server/jobs";
import { revokeConsent } from "@/lib/server/voices";

type Ctx = { params: Promise<{ slug: string; cid: string }> };

/** Revoke: disables cloned voices, flags assets, notifies admins (style corpus: purge job). */
export const POST = handler<Ctx>(async (_req, { params }) => {
  const { slug, cid } = await params;
  const { actor } = await actorFor(slug);
  const out = await revokeConsent(actor, cid);
  if (out.type === "style_corpus") await enqueue("style.revoke", { workspaceId: actor.workspaceId, consentId: cid, userId: actor.userId }, { retryLimit: 3 });
  return Response.json(out);
});
