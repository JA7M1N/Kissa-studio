import { handler, readJson } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { enqueue } from "@/lib/server/jobs";
import { styleIngestInput } from "@/lib/schemas/style";
import { queueStyleAssets } from "@/lib/server/style";

type Ctx = { params: Promise<{ slug: string }> };

/** Start ingesting uploaded files (extract, chunk, classify, embed). */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "manage_style_memory");
  const { asset_ids } = styleIngestInput.parse(await readJson(req));
  const ids = await queueStyleAssets(workspace.id, asset_ids);
  const jobId = await enqueue("style.ingest", { workspaceId: workspace.id, userId: user.id, assetIds: ids }, { retryLimit: 1 });
  return Response.json({ job_id: jobId }, { status: 202 });
});
