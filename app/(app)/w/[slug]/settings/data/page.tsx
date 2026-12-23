import { pageContext } from "@/lib/server/page";
import { Forbidden } from "@/components/app/forbidden";
import { DataPanel } from "./data-panel";

export default async function DataPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { member } = await pageContext(slug);
  if (member.role !== "owner") return <Forbidden what="data export and deletion" />;
  return <DataPanel slug={slug} />;
}
