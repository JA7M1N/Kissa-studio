import { handler } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { enqueue } from "@/lib/server/jobs";
import { revokeStyleConsent } from "@/lib/server/style";

type Ctx = { params: Promise<{ slug: string; id: string }> };

/** Revoke a style consent. Samples stop being retrievable at once; a job deletes them and the files. */
export const POST = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "manage_style_memory");
  await revokeStyleConsent({ userId: user.id }, workspace.id, id);
  const jobId = await enqueue("style.revoke", { workspaceId: workspace.id, consentId: id, userId: user.id });
  return Response.json({ job_id: jobId }, { status: 202 });
});
