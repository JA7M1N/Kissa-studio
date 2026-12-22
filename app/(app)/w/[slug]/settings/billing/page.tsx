import { pageContext } from "@/lib/server/page";
import { billingOverview } from "@/lib/server/billing";
import { env } from "@/lib/server/env";
import { Forbidden } from "@/components/app/forbidden";
import { BillingPanel } from "./billing-panel";

export const dynamic = "force-dynamic";

export default async function BillingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { workspace, forbidden } = await pageContext(slug, "manage_billing");
  if (forbidden) return <Forbidden what="billing" />;
  const data = await billingOverview(workspace.id);
  return (
    <BillingPanel
      slug={slug}
      keyId={env().RAZORPAY_KEY_ID}
      initial={JSON.parse(JSON.stringify(data))}
    />
  );
}
