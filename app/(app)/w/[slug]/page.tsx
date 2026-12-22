import Link from "next/link";
import { pageContext } from "@/lib/server/page";
import { can, ROLE_LABELS } from "@/lib/authz";
import { onboardingState } from "@/lib/server/onboarding";
import { ChecklistCard } from "@/components/onboarding/checklist-card";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

export default async function WorkspaceHome({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { workspace, member, capabilities } = await pageContext(slug);
  const onboarding = await onboardingState(workspace.id);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{workspace.name}</h1>
        <p className="text-sm text-muted-foreground">
          You are <Badge variant="secondary">{ROLE_LABELS[member.role]}</Badge> in this workspace.
        </p>
      </div>
      <ChecklistCard slug={slug} view={onboarding} canEdit={can(member, "edit_bible")} />
      <Card>
        <CardHeader>
          <CardTitle>Series</CardTitle>
          <CardDescription>
            <Link className="underline" href={`/w/${slug}/series`}>Open the writers&apos; room</Link> to create a series
            and build its bible.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Your permissions: {capabilities.join(", ").replaceAll("_", " ")}.
        </CardContent>
      </Card>
    </div>
  );
}
