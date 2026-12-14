import { pageContext } from "@/lib/server/page";
import { ROLE_LABELS } from "@/lib/authz";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

export default async function WorkspaceHome({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { workspace, member, capabilities } = await pageContext(slug);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{workspace.name}</h1>
        <p className="text-sm text-muted-foreground">
          You are <Badge variant="secondary">{ROLE_LABELS[member.role]}</Badge> in this workspace.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Series</CardTitle>
          <CardDescription>The writers&apos; room (bible, beats, scripts) arrives in Phase B.</CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Your permissions: {capabilities.join(", ").replaceAll("_", " ")}.
        </CardContent>
      </Card>
    </div>
  );
}
