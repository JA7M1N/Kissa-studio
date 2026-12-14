import { handler, readJson } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { storage } from "@/lib/server/storage";
import { prepareStyleUploads } from "@/lib/server/style";

type Ctx = { params: Promise<{ slug: string }> };

/** Create assets and presigned PUT URLs (R2) for a batch of up to 50 files. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "manage_style_memory");
  const uploads = await prepareStyleUploads({ userId: user.id }, workspace.id, await readJson(req), { storage: storage() });
  return Response.json({ uploads }, { status: 201 });
});
