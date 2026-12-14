import { pageContext } from "@/lib/server/page";
import { listPlatformProfiles } from "@/lib/server/series";
import { hasFlag } from "@/lib/flags";
import { Forbidden } from "@/components/app/forbidden";
import { NewSeriesForm } from "./new-series-form";

export default async function NewSeriesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { workspace, forbidden } = await pageContext(slug, "edit_bible");
  if (forbidden) return <Forbidden what="creating series" />;
  const profiles = await listPlatformProfiles(workspace.id);
  return (
    <NewSeriesForm
      slug={slug}
      regional={hasFlag(workspace.settings, "regional_v1")}
      defaultLanguage={workspace.settings.default_language ?? "hi"}
      profiles={profiles.map((p) => ({
        id: p.id,
        label: `${p.name} · ${p.episode_count} eps · ${p.episode_seconds_min}–${p.episode_seconds_max}s · paywall ep ${p.paywall_episode}`,
      }))}
    />
  );
}
