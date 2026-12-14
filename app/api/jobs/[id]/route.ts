import { getJob } from "@/lib/server/jobs";
import { AppError } from "@/lib/server/errors";
import { handler } from "@/lib/server/api";
import { getMembership, requireUser } from "@/lib/server/authz";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Job status for polling. Jobs that carry a workspaceId are only visible to members of
 * that workspace; system jobs (no workspace) are visible to any signed-in user.
 */
export const GET = handler<Ctx>(async (_req, { params }) => {
  const { id } = await params;
  const user = await requireUser();
  const job = await getJob(id);
  if (!job) throw new AppError("NOT_FOUND", "Job not found");
  if (job.workspaceId && !(await getMembership(job.workspaceId, user.id))) {
    throw new AppError("NOT_FOUND", "Job not found");
  }
  return Response.json({
    state: job.state,
    progress: job.progress,
    output: job.output,
    error: job.error,
  });
});
