import { z } from "zod";
import { handler, readJson } from "@/lib/server/api";
import { actorFor } from "@/lib/server/authz";
import { AppError } from "@/lib/server/errors";
import { enqueue } from "@/lib/server/jobs";
import { storage } from "@/lib/server/storage";
import { softDeleteWorkspace } from "@/lib/server/workspace-lifecycle";

type Ctx = { params: Promise<{ slug: string }> };

/** Owner: start a full data export (ZIP). Poll the returned job; its output has the key. */
export const POST = handler<Ctx>(async (_req, { params }) => {
  const { slug } = await params;
  const { ctx, actor } = await actorFor(slug);
  if (ctx.member.role !== "owner") throw new AppError("FORBIDDEN", "Only the workspace owner can export all data");
  const jobId = await enqueue("workspace.export", { workspaceId: actor.workspaceId, userId: actor.userId }, { dedupeKey: `export:${actor.workspaceId}` });
  return Response.json({ job_id: jobId }, { status: 202 });
});

const keyQuery = z.object({ key: z.string().min(1).max(500) });

/** Owner: a 1-hour download link for a finished export. */
export const GET = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { ctx, actor } = await actorFor(slug);
  if (ctx.member.role !== "owner") throw new AppError("FORBIDDEN", "Only the workspace owner can export all data");
  const { key } = keyQuery.parse({ key: new URL(req.url).searchParams.get("key") });
  if (!key.startsWith(`ws/${actor.workspaceId}/exports/`) || key.includes("..")) throw new AppError("NOT_FOUND", "Export not found");
  return Response.json({ url: await storage().presignGet(key, 3600, key.split("/").pop()) });
});

const deleteInput = z.object({ confirm_slug: z.string().min(1).max(100) });

/** Owner: delete the workspace. Hidden now; hard-deleted after 30 days. */
export const DELETE = handler<Ctx>(async (req, { params }) => {
  const { slug } = await params;
  const { actor } = await actorFor(slug);
  const { confirm_slug } = deleteInput.parse(await readJson(req));
  return Response.json(await softDeleteWorkspace(actor, confirm_slug));
});
