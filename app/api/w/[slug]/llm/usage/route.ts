import { handler } from "@/lib/server/api";
import { workspaceContext } from "@/lib/server/authz";
import { AppError } from "@/lib/server/errors";
import { llmUsage, usageQuery } from "@/lib/server/llm/usage";

type Ctx = { params: Promise<{ slug: string }> };

/** Admin-only: LLM cost by feature, model and day. ?from=YYYY-MM-DD&to=YYYY-MM-DD (IST) or ISO datetimes. */
export const GET = handler<Ctx>(async (req, { params }) => {
  const { workspace, member } = await workspaceContext((await params).slug);
  if (member.role !== "owner" && member.role !== "admin") {
    throw new AppError("FORBIDDEN", "Only owners and admins can see AI usage");
  }
  const url = new URL(req.url);
  const { from, to } = usageQuery.parse({
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
  });
  return Response.json(await llmUsage(workspace.id, from, to));
});
