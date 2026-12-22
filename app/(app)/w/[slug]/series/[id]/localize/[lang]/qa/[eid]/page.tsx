import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { localizations } from "@/db/schema";
import { AppError } from "@/lib/app-error";
import { can } from "@/lib/authz";
import { hasFlag } from "@/lib/flags";
import { db } from "@/lib/server/db";
import { qaData } from "@/lib/server/dub";
import { pageContext } from "@/lib/server/page";
import { getSeries } from "@/lib/server/series";
import { DubQa } from "./dub-qa";
import { LipsyncPanel } from "./lipsync-panel";

export default async function QaPage({
  params,
}: {
  params: Promise<{ slug: string; id: string; lang: string; eid: string }>;
}) {
  const { slug, id, lang, eid } = await params;
  const { workspace, member } = await pageContext(slug);
  const s = await getSeries(workspace.id, id).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const [loc] = await db()
    .select()
    .from(localizations)
    .where(and(eq(localizations.series_id, s.id), eq(localizations.target_language, lang)));
  if (!loc) notFound();
  const data = await qaData(workspace.id, loc.id, eid).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const lipsync = hasFlag(workspace.settings, "lipsync_beta") && Boolean(data.urls.video);
  return (
    <div className="space-y-6">
      <DubQa
        slug={slug}
        seriesId={id}
        language={lang}
        localizationId={loc.id}
        initial={JSON.parse(JSON.stringify(data))}
        canEdit={can(member, "localize")}
        canApprove={can(member, "approve_translation")}
      />
      {lipsync && (
        <LipsyncPanel
          slug={slug}
          localizationId={loc.id}
          episodeId={eid}
          durationMs={data.video_duration_ms ?? 0}
          dubbedUrl={data.urls.video ?? null}
          canEdit={can(member, "localize")}
        />
      )}
    </div>
  );
}
