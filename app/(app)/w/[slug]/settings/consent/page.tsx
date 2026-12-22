import { hasFlag } from "@/lib/flags";
import { pageContext } from "@/lib/server/page";
import { listSeries, seriesDisplayTitle } from "@/lib/server/series";
import { listConsents, listWorkspaceVoices } from "@/lib/server/voices";
import { Forbidden } from "@/components/app/forbidden";
import { ConsentRegister } from "./consent-register";

export default async function ConsentPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { workspace, forbidden } = await pageContext(slug, "manage_consent");
  if (forbidden) return <Forbidden what="the consent register" />;
  const [consents, seriesList, voices] = await Promise.all([listConsents(workspace.id), listSeries(workspace.id), listWorkspaceVoices(workspace.id)]);
  return (
    <ConsentRegister
      slug={slug}
      initial={JSON.parse(JSON.stringify(consents))}
      series={seriesList.map((s) => ({ id: s.id, title: seriesDisplayTitle(s) }))}
      voices={JSON.parse(JSON.stringify(voices))}
      cloningEnabled={hasFlag(workspace.settings, "voice_cloning")}
    />
  );
}
