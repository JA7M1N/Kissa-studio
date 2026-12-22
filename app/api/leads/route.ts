import { headers } from "next/headers";
import { handler, readJson } from "@/lib/server/api";
import { createLead } from "@/lib/server/public-tools";

/** Demo request from the landing page (no login). */
export const POST = handler(async (req) => {
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "unknown";
  const r = await createLead(await readJson(req), { ip });
  return Response.json({ id: r.id }, { status: 201 });
});
