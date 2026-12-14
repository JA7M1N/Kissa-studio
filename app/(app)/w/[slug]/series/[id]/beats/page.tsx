import { notFound } from "next/navigation";
import { pageContext } from "@/lib/server/page";
import { beatPlanner } from "@/lib/server/beats";
import { seriesDisplayTitle } from "@/lib/server/series";
import { listMembers } from "@/lib/server/workspaces";
import { can } from "@/lib/authz";
import { AppError } from "@/lib/app-error";
import { BeatPlanner } from "./beat-planner";

export default async function BeatsPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { workspace, member } = await pageContext(slug);
  const p = await beatPlanner(workspace.id, id).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const people = await listMembers(workspace.id);
  return (
    <BeatPlanner
      slug={slug}
      seriesId={id}
      title={seriesDisplayTitle(p.series)}
      canEdit={can(member, "edit_bible")}
      initial={JSON.parse(JSON.stringify({ episodes: p.episodes, rules: p.rules, format: p.series.format }))}
      characters={p.characters}
      twistIds={p.twistIds}
      members={people
        .filter((m) => ["owner", "admin", "head_writer", "writer"].includes(m.role))
        .map((m) => ({ user_id: m.user_id, label: m.email ?? m.phone ?? m.user_id }))}
    />
  );
}
