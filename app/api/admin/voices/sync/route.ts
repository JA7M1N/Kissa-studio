import { z } from "zod";
import { handler, readJson } from "@/lib/server/api";
import { requirePlatformAdmin } from "@/lib/server/authz";
import { ttsProviders } from "@/lib/server/tts";
import { syncVoices } from "@/lib/server/voices";

const input = z.object({ languages: z.array(z.string().min(2).max(10)).min(1).max(12) });

/** Pull vendor voice lists into the library (same as `pnpm voices:sync`). */
export const POST = handler(async (req: Request) => {
  await requirePlatformAdmin();
  const { languages } = input.parse(await readJson(req));
  return Response.json(await syncVoices(ttsProviders(), languages));
});
