import { handler, readJson } from "@/lib/server/api";
import { requirePlatformAdmin } from "@/lib/server/authz";
import { listTakedowns, recordEmailedTakedown } from "@/lib/server/compliance";

export const GET = handler(async () => {
  await requirePlatformAdmin();
  return Response.json({ takedowns: await listTakedowns() });
});

/** A complaint that arrived by email, entered by staff. */
export const POST = handler(async (req) => {
  const user = await requirePlatformAdmin();
  return Response.json(await recordEmailedTakedown(user.id, await readJson(req)), { status: 201 });
});
