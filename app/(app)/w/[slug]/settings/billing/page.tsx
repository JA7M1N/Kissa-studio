import { pageContext } from "@/lib/server/page";
import { Forbidden } from "@/components/app/forbidden";

export default async function BillingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { workspace, forbidden } = await pageContext(slug, "manage_billing");
  if (forbidden) return <Forbidden what="billing" />;
  return (
    <div className="space-y-2">
      <h1 className="text-2xl font-semibold">Billing</h1>
      <p className="text-sm text-muted-foreground">
        Plan: <span className="font-medium">{workspace.plan}</span>. Razorpay subscriptions and
        localization credits arrive in Phase D.
      </p>
    </div>
  );
}
