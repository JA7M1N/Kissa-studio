import { handler } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { AppError } from "@/lib/server/errors";
import { rejectSegment } from "@/lib/server/lipsync";

type Ctx = { params: Promise<{ slug: string; jid: string; idx: string }> };

export const POST = handler<Ctx>(async (_req, { params }) => {
  const { slug, jid, idx } = await params;
  const index = Number(idx);
  if (!Number.isInteger(index) || index < 0) throw new AppError("BAD_REQUEST", "Bad segment");
  const { actor } = await actorFor(slug);
  return Response.json(await rejectSegment(actor, jid, index), { status: 202 });
});
