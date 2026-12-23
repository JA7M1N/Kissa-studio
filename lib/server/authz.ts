import "server-only";
import { and, eq } from "drizzle-orm";
import type { User } from "@supabase/supabase-js";
import { members, workspaces } from "@/db/schema";
import type { Member, Workspace } from "@/db/types";
import {
  can,
  capabilitiesFor,
  roleSatisfies,
  type Capability,
  type Role,
} from "@/lib/authz";
import { AppError } from "./errors";
import { db as defaultDb, type DB } from "./db";
import { supabaseServer } from "./supabase";

export { can, capabilitiesFor };

/** The signed-in Supabase user, verified with the auth server (not just the cookie). */
export async function getSession(): Promise<{ user: User } | null> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  return { user: data.user };
}

export async function requireUser(): Promise<User> {
  const s = await getSession();
  if (!s) throw new AppError("UNAUTHENTICATED", "Please sign in");
  return s.user;
}

export async function getMembership(
  workspaceId: string,
  userId: string,
  database: DB = defaultDb(),
): Promise<(Member & { role: Role }) | null> {
  const rows = await database
    .select()
    .from(members)
    .where(and(eq(members.workspace_id, workspaceId), eq(members.user_id, userId)))
    .limit(1);
  return (rows[0] as Member & { role: Role }) ?? null;
}

/**
 * Require that `userId` (default: the signed-in user) is a member with at least `required`
 * (a minimum role or an explicit list). Non-members get NOT_FOUND so workspace ids don't leak.
 */
export async function requireRole(
  workspaceId: string,
  required: Role | readonly Role[],
  opts: { userId?: string; database?: DB } = {},
) {
  const userId = opts.userId ?? (await requireUser()).id;
  const member = await getMembership(workspaceId, userId, opts.database);
  if (!member) throw new AppError("NOT_FOUND", "Workspace not found");
  if (!roleSatisfies(member.role, required)) {
    throw new AppError("FORBIDDEN", "You don't have permission to do that");
  }
  return member;
}

export async function requireCapability(
  workspaceId: string,
  capability: Capability,
  opts: { userId?: string; database?: DB } = {},
) {
  const userId = opts.userId ?? (await requireUser()).id;
  const member = await getMembership(workspaceId, userId, opts.database);
  if (!member) throw new AppError("NOT_FOUND", "Workspace not found");
  if (!can(member, capability)) {
    throw new AppError("FORBIDDEN", "You don't have permission to do that");
  }
  return member;
}

export interface WorkspaceContext {
  user: User;
  workspace: Workspace;
  member: Member & { role: Role };
  capabilities: Capability[];
}

/** Resolve /w/[slug] for the signed-in user. Throws NOT_FOUND if they are not a member. */
export async function workspaceContext(slug: string, database: DB = defaultDb()): Promise<WorkspaceContext> {
  const user = await requireUser();
  const [ws] = await database.select().from(workspaces).where(eq(workspaces.slug, slug)).limit(1);
  // Workspaces scheduled for deletion are gone for everyone but platform staff.
  if (!ws || ws.deleted_at) throw new AppError("NOT_FOUND", "Workspace not found");
  const member = await getMembership(ws.id, user.id, database);
  if (!member) throw new AppError("NOT_FOUND", "Workspace not found");
  return { user, workspace: ws, member, capabilities: capabilitiesFor(member.role) };
}

/** Same as workspaceContext, plus a capability requirement (403 otherwise). */
export async function workspaceContextWith(slug: string, capability: Capability) {
  const ctx = await workspaceContext(slug);
  if (!can(ctx.member, capability)) {
    throw new AppError("FORBIDDEN", "You don't have permission to do that");
  }
  return ctx;
}


/** The acting member for service calls that check permissions themselves. */
export async function actorFor(slug: string) {
  const ctx = await workspaceContext(slug);
  return { ctx, actor: { workspaceId: ctx.workspace.id, userId: ctx.user.id, role: ctx.member.role } };
}

/** Platform staff (env ADMIN_EMAILS, or the older PLATFORM_ADMIN_EMAILS), for /admin. */
export function isPlatformAdmin(email: string | null | undefined, list = [process.env.ADMIN_EMAILS, process.env.PLATFORM_ADMIN_EMAILS].filter(Boolean).join(",")): boolean {
  if (!email || !list) return false;
  return list
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .includes(email.toLowerCase());
}

export async function requirePlatformAdmin(): Promise<User> {
  const user = await requireUser();
  // 404, not 403: the admin console shouldn't be discoverable.
  if (!isPlatformAdmin(user.email)) throw new AppError("NOT_FOUND", "Not found");
  return user;
}

/** For /admin pages: the signed-in admin, or a 404 for everyone else (sign-in first if anonymous). */
export async function adminPageContext(next = "/admin"): Promise<{ userId: string; email: string }> {
  const { notFound, redirect } = await import("next/navigation");
  const session = await getSession();
  if (!session) return redirect(`/login?next=${encodeURIComponent(next)}`);
  if (!isPlatformAdmin(session.user.email)) return notFound();
  return { userId: session.user.id, email: session.user.email ?? "" };
}

/** For /api/admin routes: 404 for non-admins. */
export async function adminApiContext(): Promise<{ userId: string; email: string }> {
  const user = await requirePlatformAdmin();
  return { userId: user.id, email: user.email ?? "" };
}
