import { handler } from "@/lib/server/api";
import { requirePlatformAdmin } from "@/lib/server/authz";
import { listLibrary } from "@/lib/server/voices";

export const GET = handler(async (req: Request) => {
  await requirePlatformAdmin();
  const language = new URL(req.url).searchParams.get("language");
  return Response.json({ voices: await listLibrary(language) });
});
