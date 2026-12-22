import { z } from "zod";
import { handler, readJson } from "@/lib/server/api";
import { requirePlatformAdmin } from "@/lib/server/authz";
import { actionTakedown } from "@/lib/server/compliance";

type Ctx = { params: Promise<{ id: string }> };

const body = z.object({
  action: z.enum(["disable", "reject", "note"]),
  reason: z.string().max(2000).optional(),
  note: z.string().max(2000).optional(),
  asset_id: z.uuid().optional(),
});

export const POST = handler<Ctx>(async (req, { params }) => {
  const user = await requirePlatformAdmin();
  const { id } = await params;
  return Response.json(await actionTakedown(user.id, id, body.parse(await readJson(req))));
});
