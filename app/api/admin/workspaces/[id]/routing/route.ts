import { handler, readJson } from "@/lib/server/api";
import { adminApiContext } from "@/lib/server/authz";
import { adminSetRouting } from "@/lib/server/admin";

type Ctx = { params: Promise<{ id: string }> };

export const PUT = handler<Ctx>(async (req, { params }) => {
  const { id } = await params;
  const admin = await adminApiContext();
  return Response.json({ result: await adminSetRouting(admin, id, await readJson(req)) });
});
