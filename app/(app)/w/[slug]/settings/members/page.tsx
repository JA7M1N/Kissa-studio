import { pageContext } from "@/lib/server/page";
import { listMembers, listPendingInvites } from "@/lib/server/workspaces";
import { Forbidden } from "@/components/app/forbidden";
import { MembersManager } from "./members-manager";

export default async function MembersPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { workspace, member, user, forbidden } = await pageContext(slug, "manage_members");
  if (forbidden) return <Forbidden what="member settings" />;
  const [members, invites] = await Promise.all([listMembers(workspace.id), listPendingInvites(workspace.id)]);
  return (
    <MembersManager
      slug={slug}
      actorRole={member.role}
      actorUserId={user.id}
      members={members.map((m) => ({ id: m.id, user_id: m.user_id, role: m.role, label: m.email ?? m.phone ?? m.user_id }))}
      invites={invites.map((i) => ({ id: i.id, email: i.email, role: i.role, expires_at: i.expires_at.toISOString() }))}
    />
  );
}
