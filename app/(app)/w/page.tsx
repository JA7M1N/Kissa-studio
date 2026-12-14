import { redirect } from "next/navigation";
import { requireUser } from "@/lib/server/authz";
import { listWorkspacesForUser } from "@/lib/server/workspaces";

export const dynamic = "force-dynamic";

/** After sign-in: go to the user's first workspace, or create one. */
export default async function WorkspaceIndex() {
  const user = await requireUser().catch(() => redirect("/login"));
  const list = await listWorkspacesForUser(user.id);
  if (list.length === 0) redirect("/onboarding/workspace");
  redirect(`/w/${list[0].slug}`);
}
