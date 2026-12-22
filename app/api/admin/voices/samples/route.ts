import { z } from "zod";
import { handler, readJson } from "@/lib/server/api";
import { requirePlatformAdmin } from "@/lib/server/authz";
import { enqueue } from "@/lib/server/jobs";

const input = z.object({ voice_ids: z.array(z.uuid()).max(500).optional(), language: z.string().max(10).optional() });

/** Generate missing (or the given) 10-second samples -> job 'voice.sample'. */
export const POST = handler(async (req: Request) => {
  await requirePlatformAdmin();
  const { voice_ids, language } = input.parse(await readJson(req));
  const jobId = await enqueue("voice.sample", { voiceIds: voice_ids, language }, { retryLimit: 1 });
  return Response.json({ job_id: jobId }, { status: 202 });
});
