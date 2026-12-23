import Link from "next/link";
import { pageContext } from "@/lib/server/page";
import { listWorkspacesForUser } from "@/lib/server/workspaces";
import { can } from "@/lib/authz";
import { WorkspaceSwitcher } from "@/components/app/workspace-switcher";
import { Button } from "@/components/ui/button";
import { NotificationsBell } from "@/components/app/notifications-bell";
import { LanguageSwitcher } from "@/components/app/language-switcher";
import { PostHogIdentify } from "@/components/app/posthog-identify";
import { getTranslations } from "next-intl/server";

export const dynamic = "force-dynamic";

export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { user, workspace, member } = await pageContext(slug);
  const [workspaces, t, c] = await Promise.all([listWorkspacesForUser(user.id), getTranslations("nav"), getTranslations("common")]);
  const nav = [
    { href: `/w/${slug}`, label: t("home"), show: true },
    { href: `/w/${slug}/series`, label: t("series"), show: true },
    { href: `/w/${slug}/settings/platforms`, label: t("platforms"), show: can(member, "edit_bible") },
    { href: `/w/${slug}/settings/style-memory`, label: t("styleMemory"), show: can(member, "manage_style_memory") },
    { href: `/w/${slug}/settings/evaluator`, label: t("evaluator"), show: can(member, "edit_bible") },
    { href: `/w/${slug}/settings/consent`, label: t("consent"), show: can(member, "manage_consent") },
    { href: `/w/${slug}/settings/members`, label: t("members"), show: can(member, "manage_members") },
    { href: `/w/${slug}/settings/audit`, label: t("audit"), show: can(member, "view_audit") },
    { href: `/w/${slug}/settings/billing`, label: t("billing"), show: can(member, "manage_billing") },
    { href: `/w/${slug}/settings/data`, label: t("data"), show: member.role === "owner" },
  ];
  return (
    <div className="min-h-screen">
      <PostHogIdentify userId={user.id} workspaceId={workspace.id} plan={workspace.plan} />
      <header className="flex h-14 items-center gap-4 border-b px-4">
        <Link href={`/w/${slug}`} className="text-sm font-bold tracking-tight">Kissa</Link>
        <WorkspaceSwitcher current={{ slug, name: workspace.name }} workspaces={workspaces} />
        <nav className="flex flex-wrap gap-1">
          {nav.filter((n) => n.show).map((n) => (
            <Button key={n.href} asChild variant="ghost" size="sm">
              <Link href={n.href}>{n.label}</Link>
            </Button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3 text-sm text-muted-foreground">
          <LanguageSwitcher />
          <NotificationsBell slug={slug} />
          <span>{user.email ?? user.phone}</span>
          <form action="/logout" method="post">
            <Button size="sm" variant="outline" type="submit">{c("signOut")}</Button>
          </form>
        </div>
      </header>
      <main className="mx-auto max-w-6xl p-6">{children}</main>
    </div>
  );
}
