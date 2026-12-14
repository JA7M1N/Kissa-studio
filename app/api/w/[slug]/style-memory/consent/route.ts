import { handler, readJson } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { createStyleConsent } from "@/lib/server/style";

type Ctx = { params: Promise<{ slug: string }> };

/** Record the rights confirmation that must precede every style upload batch. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "manage_style_memory");
  const c = await createStyleConsent({ userId: user.id }, workspace.id, await readJson(req));
  return Response.json({ consent: { id: c.id } }, { status: 201 });
});
