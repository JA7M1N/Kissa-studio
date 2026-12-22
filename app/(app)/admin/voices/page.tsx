import { notFound, redirect } from "next/navigation";
import { getSession, isPlatformAdmin } from "@/lib/server/authz";
import { isTagged, listLibrary } from "@/lib/server/voices";
import { VoiceTagger } from "./voice-tagger";

export const dynamic = "force-dynamic";

/** Platform staff only: tag library voices on 8 axes and generate samples. */
export default async function AdminVoicesPage({ searchParams }: { searchParams: Promise<{ language?: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login?next=/admin/voices");
  if (!isPlatformAdmin(session.user.email)) notFound();
  const { language = "hi" } = await searchParams;
  const all = await listLibrary(null);
  const counts: Record<string, { total: number; tagged: number }> = {};
  for (const v of all) {
    counts[v.language] ??= { total: 0, tagged: 0 };
    counts[v.language].total++;
    if (v.active && isTagged(v.attributes as never)) counts[v.language].tagged++;
  }
  return <VoiceTagger language={language} counts={counts} initial={JSON.parse(JSON.stringify(all.filter((v) => v.language === language)))} />;
}
