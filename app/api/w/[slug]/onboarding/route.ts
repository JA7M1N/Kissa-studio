import { z } from "zod";
import { handler, readJson } from "@/lib/server/api";
import { workspaceContext, workspaceContextWith } from "@/lib/server/authz";
import { onboardingState, setOnboardingDismissed } from "@/lib/server/onboarding";

type Ctx = { params: Promise<{ slug: string }> };

export const GET = handler<Ctx>(async (_req, { params }) => {
  const { slug } = await params;
  const { workspace } = await workspaceContext(slug);
  return Response.json(await onboardingState(workspace.id));
});

export const PATCH = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "edit_bible");
  const { dismissed } = z.object({ dismissed: z.boolean() }).parse(await readJson(req));
  await setOnboardingDismissed({ userId: user.id }, workspace.id, dismissed);
  return Response.json({ ok: true });
});
