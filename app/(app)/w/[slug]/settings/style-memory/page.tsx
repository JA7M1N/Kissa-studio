import { pageContext } from "@/lib/server/page";
import { listStyleLibrary } from "@/lib/server/style";
import { Forbidden } from "@/components/app/forbidden";
import { StyleMemory } from "./style-memory";

export default async function StyleMemoryPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { workspace, forbidden } = await pageContext(slug, "manage_style_memory");
  if (forbidden) return <Forbidden what="style memory" />;
  const lib = await listStyleLibrary(workspace.id);
  return <StyleMemory slug={slug} initial={JSON.parse(JSON.stringify(lib))} />;
}
