import { handler, readJson } from "@/lib/server/api";
import { guestComment } from "@/lib/server/editor";

type Ctx = { params: Promise<{ token: string }> };

/** Public: a guest reviewer comments through a review link (name + email required). */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { token } = await params;
  const c = await guestComment(token, await readJson(req));
  return Response.json({ comment: { id: c.id } }, { status: 201 });
});
