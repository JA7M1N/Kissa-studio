import "server-only";
import { notFound, redirect } from "next/navigation";
import type { Capability } from "@/lib/authz";
import { can } from "@/lib/authz";
import { AppError } from "./errors";
import { workspaceContext, type WorkspaceContext } from "./authz";

/**
 * Load the workspace context for a page. Redirects to /login when signed out, 404s for
 * non-members, and returns `forbidden: true` when the member lacks `capability`.
 */
export async function pageContext(
  slug: string,
  capability?: Capability,
): Promise<WorkspaceContext & { forbidden: boolean }> {
  try {
    const ctx = await workspaceContext(slug);
    return { ...ctx, forbidden: capability ? !can(ctx.member, capability) : false };
  } catch (err) {
    if (err instanceof AppError && err.code === "UNAUTHENTICATED") redirect(`/login?next=/w/${slug}`);
    if (err instanceof AppError && err.code === "NOT_FOUND") notFound();
    throw err;
  }
}
