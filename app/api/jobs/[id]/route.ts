import { getJob } from "@/lib/server/jobs";
import { AppError, toResponse } from "@/lib/server/errors";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const job = await getJob(id);
    if (!job) throw new AppError("NOT_FOUND", "Job not found");
    return Response.json({
      state: job.state,
      progress: job.progress,
      output: job.output,
      error: job.error,
    });
  } catch (err) {
    return toResponse(err);
  }
}
