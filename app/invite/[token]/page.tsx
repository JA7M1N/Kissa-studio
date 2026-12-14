import Link from "next/link";
import { getSession } from "@/lib/server/authz";
import { getInviteByToken } from "@/lib/server/workspaces";
import { ROLE_LABELS } from "@/lib/authz";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AcceptInviteButton } from "./accept-button";

export const dynamic = "force-dynamic";

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invite = await getInviteByToken(token);
  const session = await getSession();
  const expired = invite && invite.expires_at.getTime() < Date.now();

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <Card className="w-full max-w-md">
        {!invite || expired || invite.accepted_at ? (
          <CardHeader>
            <CardTitle>This invite can&apos;t be used</CardTitle>
            <CardDescription>
              {!invite ? "The link is invalid." : expired ? "It has expired." : "It has already been accepted."} Ask
              the person who invited you for a new link.
            </CardDescription>
          </CardHeader>
        ) : (
          <>
            <CardHeader>
              <CardTitle>Join {invite.workspace_name}</CardTitle>
              <CardDescription>
                You&apos;ve been invited as {ROLE_LABELS[invite.role]} ({invite.email}).
              </CardDescription>
            </CardHeader>
            <CardContent>
              {session ? (
                <AcceptInviteButton token={token} />
              ) : (
                <Button asChild className="w-full">
                  <Link href={`/login?next=/invite/${token}`}>Sign in to accept</Link>
                </Button>
              )}
            </CardContent>
          </>
        )}
      </Card>
    </main>
  );
}
