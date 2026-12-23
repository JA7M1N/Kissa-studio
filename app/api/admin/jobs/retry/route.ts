import { handler, readJson } from "@/lib/server/api";
import { adminApiContext } from "@/lib/server/authz";
import { retryFailedJob } from "@/lib/server/admin";

export const POST = handler(async (req) => {
  const admin = await adminApiContext();
  return Response.json(await retryFailedJob(admin, await readJson(req)));
});
