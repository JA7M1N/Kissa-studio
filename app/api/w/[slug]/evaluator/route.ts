import { z } from "zod";
import { can } from "@/lib/authz";
import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { AppError } from "@/lib/server/errors";
import { calibration, saveHumanScores } from "@/lib/server/eval";

type Ctx = { params: Promise<{ slug: string }> };

/** Calibration report: human vs model agreement per dimension. */
export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug } = await params;
  const { actor } = await actorFor(slug);
  if (!can({ role: actor.role }, "edit_bible")) throw new AppError("FORBIDDEN", "Only head writers can calibrate the evaluator");
  return Response.json(await calibration(actor.workspaceId));
});

/** {episode_id, scores:{dimension:0-10}, note?}: store human scores (model='human'). */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { actor } = await actorFor(slug);
  const body = z.object({ episode_id: z.uuid() }).loose().parse(await readJson(req));
  const row = await saveHumanScores(actor, body.episode_id, body);
  return Response.json({ evaluation_id: row.id }, { status: 201 });
});
