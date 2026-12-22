import { and, eq, inArray } from "drizzle-orm";
import { episodes } from "@/db/schema";
import { handler, readJson } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { db } from "@/lib/server/db";
import { AppError } from "@/lib/server/errors";
import { enqueue } from "@/lib/server/jobs";
import { generateDraftInput } from "@/lib/schemas/script";
import { canGenerateFor, markDrafting } from "@/lib/server/scripts";
import { getSeries } from "@/lib/server/series";

type Ctx = { params: Promise<{ slug: string; id: string }> };

/** Generate drafts: one episode → 'script.draft', several → 'script.batch' (sequential). */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace, member } = await workspaceContextWith(slug, "write_scripts");
  await getSeries(workspace.id, id);
  const { episode_ids } = generateDraftInput.parse(await readJson(req));
  const rows = await db()
    .select()
    .from(episodes)
    .where(and(eq(episodes.series_id, id), inArray(episodes.id, episode_ids)));
  if (rows.length !== new Set(episode_ids).size) throw new AppError("NOT_FOUND", "Some episodes were not found");
  const denied = rows.filter((r) => !canGenerateFor(member, r));
  if (denied.length) {
    throw new AppError("FORBIDDEN", `You can only generate episodes assigned to you (not ${denied.map((d) => d.number).join(", ")})`);
  }
  const base = { workspaceId: workspace.id, seriesId: id, userId: user.id };
  const jobId =
    rows.length === 1
      ? await enqueue("script.draft", { ...base, episodeId: rows[0].id }, { dedupeKey: `script:${rows[0].id}`, retryLimit: 1 })
      : await enqueue("script.batch", { ...base, episodeIds: rows.map((r) => r.id) }, { dedupeKey: `scripts:${id}`, retryLimit: 0 });
  await markDrafting(db(), rows.map((r) => r.id));
  return Response.json({ job_id: jobId }, { status: 202 });
});
