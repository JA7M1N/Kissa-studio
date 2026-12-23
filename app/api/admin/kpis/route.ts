import { handler } from "@/lib/server/api";
import { adminApiContext } from "@/lib/server/authz";
import { kpiReport } from "@/lib/server/kpis";

export const GET = handler(async () => {
  await adminApiContext();
  return Response.json(await kpiReport());
});
