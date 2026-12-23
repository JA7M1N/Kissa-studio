import Link from "next/link";
import { adminPageContext } from "@/lib/server/authz";

export const dynamic = "force-dynamic";

/** Platform staff only (ADMIN_EMAILS). Everyone else gets a 404. */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await adminPageContext();
  const nav = [
    ["/admin", "Workspaces"],
    ["/admin/kpis", "KPIs"],
    ["/admin/jobs", "Jobs"],
    ["/admin/pricing", "Pricing"],
    ["/admin/voices", "Voices"],
    ["/admin/takedowns", "Takedowns"],
  ];
  return (
    <div className="min-h-screen">
      <header className="flex h-12 items-center gap-4 border-b bg-muted/40 px-4 text-sm">
        <span className="font-bold">Kissa admin</span>
        <nav className="flex gap-3">
          {nav.map(([href, label]) => (
            <Link key={href} href={href} className="hover:underline">{label}</Link>
          ))}
        </nav>
        <span className="ml-auto text-muted-foreground">{admin.email}</span>
      </header>
      <div className="mx-auto max-w-7xl p-6">{children}</div>
    </div>
  );
}
