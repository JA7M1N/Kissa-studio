import { getTranslations } from "next-intl/server";
import { can } from "@/lib/authz";
import { pageContext } from "@/lib/server/page";
import { listPlatformProfiles } from "@/lib/server/series";
import { PlatformProfiles } from "./platform-profiles";

export default async function PlatformsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { workspace, member } = await pageContext(slug);
  const [profiles, t] = await Promise.all([listPlatformProfiles(workspace.id), getTranslations("profiles")]);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
      </div>
      <PlatformProfiles
        slug={slug}
        canEdit={can(member, "edit_bible")}
        profiles={profiles.map((p) => ({
          id: p.id,
          name: p.name,
          min: p.episode_seconds_min,
          max: p.episode_seconds_max,
          count: p.episode_count,
          paywall: p.paywall_episode > p.episode_count ? 0 : p.paywall_episode,
        }))}
      />
    </div>
  );
}
