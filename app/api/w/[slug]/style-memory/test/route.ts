import { handler, readJson } from "@/lib/server/api";
import { workspaceContextWith } from "@/lib/server/authz";
import { gateway } from "@/lib/server/llm";
import { assertAiRateLimit } from "@/lib/server/rate-limit";
import { testRetrievalInput } from "@/lib/schemas/style";
import { retrieveStyleExamples } from "@/lib/server/style";

type Ctx = { params: Promise<{ slug: string }> };

/** "Test retrieval": embed a line and show the closest style samples. */
export const POST = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { user, workspace } = await workspaceContextWith(slug, "manage_style_memory");
  await assertAiRateLimit({ userId: user.id, workspaceId: workspace.id });
  const input = testRetrievalInput.parse(await readJson(req));
  const examples = await retrieveStyleExamples(
    {
      workspaceId: workspace.id,
      userId: user.id,
      language: input.language,
      genre: input.genre,
      sceneTypes: input.scene_types,
      queryText: input.query,
      k: input.k,
    },
    { gateway: gateway() },
  );
  return Response.json({ examples });
});
