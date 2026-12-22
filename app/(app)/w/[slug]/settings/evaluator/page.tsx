import { pageContext } from "@/lib/server/page";
import { calibration, calibrationCandidates } from "@/lib/server/eval";
import { Forbidden } from "@/components/app/forbidden";
import { Calibration } from "./calibration";

export default async function EvaluatorPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { workspace, forbidden } = await pageContext(slug, "edit_bible");
  if (forbidden) return <Forbidden what="evaluator calibration" />;
  const [report, candidates] = await Promise.all([calibration(workspace.id), calibrationCandidates(workspace.id)]);
  return <Calibration slug={slug} initial={JSON.parse(JSON.stringify(report))} candidates={JSON.parse(JSON.stringify(candidates))} />;
}
