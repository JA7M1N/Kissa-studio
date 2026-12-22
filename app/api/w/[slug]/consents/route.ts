import { handler, readMultipart } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { AppError } from "@/lib/server/errors";
import { can } from "@/lib/authz";
import { CONSENT_DOC_MAX_BYTES, createConsent, listConsents } from "@/lib/server/voices";

type Ctx = { params: Promise<{ slug: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug } = await params;
  const { actor } = await actorFor(slug);
  if (!can({ role: actor.role }, "manage_consent")) throw new AppError("FORBIDDEN", "Only owners and admins see consent records");
  return Response.json({ consents: await listConsents(actor.workspaceId) });
});

/** multipart: meta = consent JSON, file = signed document (PDF or image, optional). */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { actor } = await actorFor(slug);
  const { meta, file } = await readMultipart(req, { maxBytes: CONSENT_DOC_MAX_BYTES });
  return Response.json({ consent: await createConsent(actor, meta, file) }, { status: 201 });
});
