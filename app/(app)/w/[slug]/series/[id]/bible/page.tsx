import Link from "next/link";
import { pageContext } from "@/lib/server/page";
import { getSeries, seriesDisplayTitle } from "@/lib/server/series";
import { getBible, sectionsOf } from "@/lib/server/bible";
import { can } from "@/lib/authz";
import { AppError } from "@/lib/app-error";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import { genreLabel } from "@/lib/tropes";
import { notFound } from "next/navigation";
import { BibleEditor } from "./bible-editor";

export default async function BiblePage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { workspace, member } = await pageContext(slug);
  const s = await getSeries(workspace.id, id).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const bible = await getBible(s.id);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{seriesDisplayTitle(s)}</h1>
        <p className="text-sm text-muted-foreground">
          {LANGUAGE_LABELS[s.language] ?? s.language} · {genreLabel(s.genre)} · {s.format.episode_count} episodes ·
          paywall at ep {s.format.paywall_episode} ·{" "}
          <Link className="underline" href={`/w/${slug}/series/${s.id}/beats`}>
            Beat planner
          </Link>{" "}
          ·{" "}
          <Link className="underline" href={`/w/${slug}/series/${s.id}/episodes`}>
            Episodes
          </Link>
        </p>
      </div>
      <BibleEditor
        slug={slug}
        seriesId={s.id}
        canEdit={can(member, "edit_bible")}
        initial={{
          sections: sectionsOf(bible),
          locked: bible.locked_sections,
          version: bible.version,
        }}
      />
    </div>
  );
}
