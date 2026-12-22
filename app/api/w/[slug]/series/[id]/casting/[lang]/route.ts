import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { ttsProviders } from "@/lib/server/tts";
import { castingData, chooseCasting, previewCasting } from "@/lib/server/voices";

type Ctx = { params: Promise<{ slug: string; id: string; lang: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug, id, lang } = await params;
  const { actor } = await actorFor(slug);
  const d = await castingData(actor.workspaceId, id, lang);
  return Response.json({ voices: d.voices, characters: d.characters });
});

/** Choose / lock: {character_id, voice_id, locked}. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, id, lang } = await params;
  const { actor } = await actorFor(slug);
  return Response.json({ casting: await chooseCasting(actor, id, lang, await readJson(req)) });
});

/** Preview the character's first line in a voice: {character_id, voice_id}. */
export const PUT = handler<Ctx>(async (req, { params }) => {
  const { slug, id, lang } = await params;
  const { actor } = await actorFor(slug);
  return Response.json(await previewCasting(actor, id, lang, await readJson(req), { providers: ttsProviders() }));
});
