import { notFound } from "next/navigation";
import { AppError } from "@/lib/app-error";
import { can } from "@/lib/authz";
import { pageContext } from "@/lib/server/page";
import { reviewData } from "@/lib/server/localization";
import { seriesDisplayTitle } from "@/lib/server/series";
import { ReviewDesk } from "./review-desk";

export default async function LocalizePage({
  params,
}: {
  params: Promise<{ slug: string; id: string; lang: string }>;
}) {
  const { slug, id, lang } = await params;
  const { workspace, member } = await pageContext(slug);
  const data = await reviewData(workspace.id, id, lang).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  return (
    <ReviewDesk
      slug={slug}
      seriesId={id}
      title={seriesDisplayTitle(data.series)}
      sourceLanguage={data.series.language}
      localization={{
        id: data.localization.id,
        target_language: data.localization.target_language,
        status: data.localization.status,
      }}
      initial={JSON.parse(JSON.stringify(data.lines))}
      canEdit={can(member, "localize")}
      canApprove={can(member, "approve_translation")}
      canComment={can(member, "comment")}
    />
  );
}
