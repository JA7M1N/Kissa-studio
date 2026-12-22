import { AppError } from "@/lib/server/errors";
import { storage } from "@/lib/server/storage";
import { handler, readJson } from "@/lib/server/api";
import { requirePlatformAdmin } from "@/lib/server/authz";
import { listLibrary, tagVoice } from "@/lib/server/voices";

type Ctx = { params: Promise<{ vid: string }> };

/** {attributes, active?} */
export const PATCH = handler<Ctx>(async (req, { params }) => {
  await requirePlatformAdmin();
  const { vid } = await params;
  return Response.json({ voice: await tagVoice(vid, await readJson(req)) });
});

/** Signed URL for the voice's library sample. */
export const GET = handler<Ctx>(async (_req, { params }) => {
  await requirePlatformAdmin();
  const { vid } = await params;
  const [v] = (await listLibrary(null)).filter((x) => x.id === vid);
  if (!v?.sample_key) throw new AppError("NOT_FOUND", "No sample yet");
  return Response.json({ url: await storage().presignGet(v.sample_key, 600) });
});
