import { randomUUID } from "node:crypto";
import { cookies, headers } from "next/headers";
import { handler, readJson } from "@/lib/server/api";
import { DEVICE_COOKIE } from "@/lib/hookcheck";
import { gateway } from "@/lib/server/llm";
import { runHookCheck } from "@/lib/server/public-tools";

export const dynamic = "force-dynamic";

/** Public Hook Checker (no login). 5 checks a day per IP and per device; Turnstile when configured. */
export const POST = handler(async (req) => {
  const h = await headers();
  const jar = await cookies();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "unknown";
  let deviceId = jar.get(DEVICE_COOKIE)?.value ?? "";
  if (!/^[0-9a-f-]{36}$/.test(deviceId)) {
    deviceId = randomUUID();
    jar.set(DEVICE_COOKIE, deviceId, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 365 * 86400, path: "/" });
  }
  const out = await runHookCheck(await readJson(req), { ip, deviceId }, { gateway: gateway() });
  return Response.json(out);
});
