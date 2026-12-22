import { notFound } from "next/navigation";
import { AppError } from "@/lib/app-error";
import { can } from "@/lib/authz";
import { pageContext } from "@/lib/server/page";
import { episodesTable } from "@/lib/server/scripts";
import { seriesDisplayTitle } from "@/lib/server/series";
import { latestSeriesEvaluation } from "@/lib/server/eval";
import { EpisodesTable } from "./episodes-table";
import { SeriesHealth } from "./series-health";
import { ExportsPanel } from "./exports-panel";
import { listExports } from "@/lib/server/exports";
import { listLocalizations } from "@/lib/server/localization";
import { LocalizePanel } from "./localize-panel";

export default async function EpisodesPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { workspace, member } = await pageContext(slug);
  const t = await episodesTable(workspace.id, id).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const [health, exportsList, locs] = await Promise.all([latestSeriesEvaluation(workspace.id, id), listExports(workspace.id, id), listLocalizations(workspace.id, id)]);
  return (
    <div className="space-y-6">
    <EpisodesTable
      slug={slug}
      seriesId={id}
      title={seriesDisplayTitle(t.series)}
      userId={member.user_id}
      canGenerateAll={can(member, "edit_bible")}
      canWrite={can(member, "write_scripts")}
      canApprove={can(member, "approve_episode")}
      format={{ min: t.series.format.episode_seconds_min, max: t.series.format.episode_seconds_max }}
      initial={JSON.parse(JSON.stringify(t.rows))}
    />
    {(can(member, "write_scripts") || can(member, "localize")) && (
      <ExportsPanel slug={slug} seriesId={id} initial={JSON.parse(JSON.stringify(exportsList))} episodeCount={t.rows.length} />
    )}
    <LocalizePanel slug={slug} seriesId={id} sourceLanguage={t.series.language} initial={locs} canStart={can(member, "localize")} />
    <SeriesHealth slug={slug} seriesId={id} initial={JSON.parse(JSON.stringify(health))} canRun={can(member, "edit_bible")} />
    </div>
  );
}
