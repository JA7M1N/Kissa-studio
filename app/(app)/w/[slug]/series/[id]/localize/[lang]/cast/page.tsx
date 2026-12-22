import { notFound } from "next/navigation";
import { AppError } from "@/lib/app-error";
import { can } from "@/lib/authz";
import { pageContext } from "@/lib/server/page";
import { seriesDisplayTitle } from "@/lib/server/series";
import { castingData } from "@/lib/server/voices";
import { CastingBoard } from "./casting-board";

export default async function CastPage({
  params,
}: {
  params: Promise<{ slug: string; id: string; lang: string }>;
}) {
  const { slug, id, lang } = await params;
  const { workspace, member } = await pageContext(slug);
  const d = await castingData(workspace.id, id, lang).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  return (
    <CastingBoard
      slug={slug}
      seriesId={id}
      language={lang}
      title={seriesDisplayTitle(d.series)}
      voices={JSON.parse(JSON.stringify(d.voices))}
      initial={JSON.parse(JSON.stringify(d.characters))}
      canCast={can(member, "localize")}
    />
  );
}
