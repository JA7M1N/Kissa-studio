import { notFound } from "next/navigation";
import { AppError } from "@/lib/app-error";
import { can } from "@/lib/authz";
import { languageConfig } from "@/lib/languages";
import type { ScriptContent } from "@/lib/schemas/script";
import { canEdit, editorData, listComments } from "@/lib/server/editor";
import { latestEpisodeEvaluation } from "@/lib/server/eval";
import { pageContext } from "@/lib/server/page";
import { seriesDisplayTitle } from "@/lib/server/series";
import { listMembers } from "@/lib/server/workspaces";
import { ScriptEditor } from "@/components/script-editor/script-editor";

export default async function EpisodeEditorPage({ params }: { params: Promise<{ slug: string; id: string; eid: string }> }) {
  const { slug, id, eid } = await params;
  const { workspace, member, user } = await pageContext(slug);
  const d = await editorData(workspace.id, eid).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  if (d.series.id !== id) notFound();
  const [people, comments, evaluation] = await Promise.all([listMembers(workspace.id), listComments(workspace.id, eid), latestEpisodeEvaluation(workspace.id, eid)]);
  const label = (m: { email: string | null; phone: string | null; user_id: string }) => m.email ?? m.phone ?? m.user_id.slice(0, 8);
  const blocks = d.version ? (d.version.content as ScriptContent).blocks : [{ id: "b1", type: "scene" as const, text: "INT. LOCATION - DAY" }];
  const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
  return (
    <ScriptEditor
      slug={slug}
      seriesId={id}
      seriesTitle={seriesDisplayTitle(d.series)}
      episode={{ id: d.episode.id, number: d.episode.number, title: d.episode.title, status: d.episode.status, current_version_id: d.episode.current_version_id }}
      language={d.series.language}
      bcp47={languageConfig(d.series.language).bcp47}
      script={d.script}
      format={{ min: d.series.format.episode_seconds_min, max: d.series.format.episode_seconds_max }}
      cps={d.cps}
      beat={plain(d.beat)}
      characters={d.characters}
      glossary={d.glossary}
      blocks={plain(blocks)}
      version={d.version ? { id: d.version.id, version_no: d.version.version_no, ai_share_pct: d.version.ai_share_pct, source: d.version.source } : null}
      lastAiBlocks={plain(d.lastAiBlocks)}
      me={{ userId: user.id, label: user.email ?? user.phone ?? "Me" }}
      perms={{
        edit: canEdit({ role: member.role, userId: user.id }, { assignee_id: d.episode.assignee_id, status: "draft" }),
        comment: can(member, "comment"),
        approve: can(member, "approve_episode"),
      }}
      members={people.filter((m) => m.user_id !== user.id).map((m) => ({ user_id: m.user_id, label: label(m) }))}
      comments={plain(comments)}
      evaluation={plain(evaluation)}
      canRunDoctor={can(member, "write_scripts")}
    />
  );
}
