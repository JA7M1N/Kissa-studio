import { can } from "@/lib/authz";
import { exportInput } from "@/lib/schemas/exports";
import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { AppError } from "@/lib/server/errors";
import { listExports } from "@/lib/server/exports";
import { enqueue } from "@/lib/server/jobs";
import { getSeries } from "@/lib/server/series";

type Ctx = { params: Promise<{ slug: string; id: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, id } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ exports: await listExports(actor.workspaceId, id) });
});

/** {kind: pdf|fountain|xlsx|json|package, options} -> job 'export.run'. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, id } = await params;
  const { actor } = await actorFor(slug);
  if (!can({ role: actor.role }, "write_scripts") && !can({ role: actor.role }, "localize")) throw new AppError("FORBIDDEN", "You can't export scripts");
  const input = exportInput.parse(await readJson(req));
  const s = await getSeries(actor.workspaceId, id);
  const jobId = await enqueue("export.run", { workspaceId: actor.workspaceId, userId: actor.userId, seriesId: s.id, kind: input.kind, options: input.options }, { retryLimit: 1 });
  return Response.json({ job_id: jobId }, { status: 202 });
});
