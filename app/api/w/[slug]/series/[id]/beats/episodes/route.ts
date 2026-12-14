import { z } from "zod";
import { handler } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { addEpisode } from "@/lib/server/beats";

type Ctx = { params: Promise<{ slug: string; id: string }> };
const input = z.object({ after: z.number().int().min(0).nullable().default(null) });

/** Insert an empty episode after episode `after` (null = at the end); later episodes shift. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug, id } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  const { after } = input.parse(await req.json().catch(() => ({})));
  return Response.json({ episode: await addEpisode({ userId: user.id }, workspace.id, id, after) }, { status: 201 });
});
