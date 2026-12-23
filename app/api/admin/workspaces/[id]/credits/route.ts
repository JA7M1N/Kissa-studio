import { handler, readJson } from "@/lib/server/api";
import { adminApiContext } from "@/lib/server/authz";
import { adminGrantCredits } from "@/lib/server/admin";

type Ctx = { params: Promise<{ id: string }> };

export const POST = handler<Ctx>(async (req, { params }) => {
  const { id } = await params;
  const admin = await adminApiContext();
  return Response.json({ result: await adminGrantCredits(admin, id, await readJson(req)) });
});
