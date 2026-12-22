import { handler, readMultipart } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { ttsProviders } from "@/lib/server/tts";
import { cloneVoice, listWorkspaceVoices } from "@/lib/server/voices";

type Ctx = { params: Promise<{ slug: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ voices: await listWorkspaceVoices(actor.workspaceId) });
});

/** multipart: meta = {name, language, consent_record_id, series_id?, provider}, file = reference audio. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { actor } = await actorFor(slug);
  const { meta, file } = await readMultipart(req, { fileRequired: true, maxBytes: 10 * 1024 * 1024 });
  return Response.json({ voice: await cloneVoice(actor, meta, file!, { providers: ttsProviders() }) }, { status: 201 });
});
