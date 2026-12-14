import { redirect } from "next/navigation";
import { requireUser } from "@/lib/server/authz";
import { CreateWorkspaceForm } from "./create-workspace-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Create your workspace · Kissa Studio" };

export default async function OnboardingWorkspace() {
  await requireUser().catch(() => redirect("/login?next=/onboarding/workspace"));
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <CreateWorkspaceForm />
    </main>
  );
}
