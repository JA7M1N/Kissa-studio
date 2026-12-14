import { handler } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { assertNotLocked, bibleJobData } from "@/lib/server/bible";
import { enqueue } from "@/lib/server/jobs";
import { getSeries } from "@/lib/server/series";

type Ctx = { params: Promise<{ slug: string; id: string; key: string }> };

/** Regenerate one section (with optional instructions), then re-run the consistency check. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, id, key } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  await getSeries(workspace.id, id);
  const body = await req.json().catch(() => ({}));
  const data = bibleJobData({ workspaceId: workspace.id, seriesId: id, userId: user.id }, body, key);
  await assertNotLocked(id, key);
  const jobId = await enqueue("bible.generate", data, { dedupeKey: `bible:${id}` });
  return Response.json({ job_id: jobId }, { status: 202 });
});
