import "server-only";
import { identifyWorkspace } from "./analytics";
import { PLANS } from "@/lib/billing/plans";
import { assertSeatAvailable } from "./billing/entitlements";
import { randomBytes } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { creditLedger, invites, members, workspaces } from "@/db/schema";
import type { Invite, Workspace } from "@/db/types";
import { can, canAssignRole, ROLES, type Role } from "@/lib/authz";
import { workspaceSlugSchema } from "@/lib/slug";
import { audit } from "./audit";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";

export const STUDIO_TYPES = [
  "production_house",
  "regional_studio",
  "agency",
  "freelance_writer",
] as const;
export const PRIMARY_LANGUAGES = ["hi", "hinglish", "en-IN", "ta", "te", "kn", "bn", "mr"] as const;

export const createWorkspaceInput = z.object({
  name: z.string().trim().min(2, "Name is too short").max(80),
  slug: workspaceSlugSchema,
  primary_language: z.enum(PRIMARY_LANGUAGES),
  studio_type: z.enum(STUDIO_TYPES),
});
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceInput>;

export const inviteInput = z.object({
  email: z.email().transform((e) => e.trim().toLowerCase()),
  role: z.enum(ROLES),
});

export const changeRoleInput = z.object({ role: z.enum(ROLES) });

const INVITE_TTL_DAYS = 7;

interface Actor {
  userId: string;
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/** Create a workspace; the creator becomes its owner. */
export async function createWorkspace(
  actor: Actor,
  raw: unknown,
  database: DB = defaultDb(),
): Promise<Workspace> {
  const input = createWorkspaceInput.parse(raw);
  try {
    return await database.transaction(async (tx) => {
      const [ws] = await tx
        .insert(workspaces)
        .values({
          name: input.name,
          slug: input.slug,
          settings: {
            default_language: input.primary_language,
            studio_type: input.studio_type,
            monthly_llm_budget_paise: PLANS.trial.llm_budget_paise,
            flags: {},
          },
          plan: "trial",
          trial_ends_at: new Date(Date.now() + PLANS.trial.days * 86_400_000),
        })
        .returning();
      // Trial: included localization minutes, expiring with the trial.
      const trialMs = PLANS.trial.minutes * 60_000;
      await tx.update(workspaces).set({ credit_balance_ms: trialMs }).where(eq(workspaces.id, ws.id));
      await tx.insert(creditLedger).values({ workspace_id: ws.id, delta_ms: trialMs, balance_after_ms: trialMs, reason: "plan_grant", ref: "trial", remaining_ms: trialMs, expires_at: ws.trial_ends_at, note: "Trial minutes" });
      const [m] = await tx
        .insert(members)
        .values({ workspace_id: ws.id, user_id: actor.userId, role: "owner" })
        .returning();
      await audit(
        {
          workspaceId: ws.id,
          actorId: actor.userId,
          action: "workspace.created",
          target: { type: "workspace", id: ws.id },
          payload: { name: ws.name, slug: ws.slug },
        },
        tx,
      );
      await audit(
        {
          workspaceId: ws.id,
          actorId: actor.userId,
          action: "member.added",
          target: { type: "member", id: m.id },
          payload: { user_id: actor.userId, role: "owner", via: "workspace_create" },
        },
        tx,
      );
      identifyWorkspace(ws.id, { plan: "trial", studio_type: input.studio_type ?? null, language: input.primary_language ?? null });
      return ws;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError("CONFLICT", "That workspace URL is taken");
    throw err;
  }
}

export async function listWorkspacesForUser(userId: string, database: DB = defaultDb()) {
  return database
    .select({ id: workspaces.id, name: workspaces.name, slug: workspaces.slug, role: members.role })
    .from(members)
    .innerJoin(workspaces, eq(members.workspace_id, workspaces.id))
    .where(and(eq(members.user_id, userId), isNull(workspaces.deleted_at)))
    .orderBy(asc(workspaces.name));
}

async function actorMember(tx: DB, workspaceId: string, userId: string) {
  const [m] = await tx
    .select()
    .from(members)
    .where(and(eq(members.workspace_id, workspaceId), eq(members.user_id, userId)))
    .limit(1);
  if (!m) throw new AppError("NOT_FOUND", "Workspace not found");
  return m as typeof m & { role: Role };
}

/** Create an invite. Returns the invite with its token (to build the accept link). */
export async function createInvite(
  actor: Actor,
  workspaceId: string,
  raw: unknown,
  database: DB = defaultDb(),
): Promise<Invite> {
  const input = inviteInput.parse(raw);
  return database.transaction(async (tx) => {
    const me = await actorMember(tx as unknown as DB, workspaceId, actor.userId);
    if (!can(me, "manage_members")) throw new AppError("FORBIDDEN", "Only owners and admins can invite");
    await assertSeatAvailable(workspaceId, tx as unknown as DB);
    if (!canAssignRole(me.role, input.role)) {
      throw new AppError("FORBIDDEN", "Only an owner can invite another owner");
    }
    const token = randomBytes(32).toString("base64url");
    const [inv] = await tx
      .insert(invites)
      .values({
        workspace_id: workspaceId,
        email: input.email,
        role: input.role,
        token,
        invited_by: actor.userId,
        expires_at: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000),
      })
      .returning();
    await audit(
      {
        workspaceId,
        actorId: actor.userId,
        action: "invite.created",
        target: { type: "invite", id: inv.id },
        payload: { email: input.email, role: input.role },
      },
      tx,
    );
    return inv;
  });
}

/** Look up an invite for the accept page (no auth needed to view basic details). */
export async function getInviteByToken(token: string, database: DB = defaultDb()) {
  const [row] = await database
    .select({
      id: invites.id,
      email: invites.email,
      role: invites.role,
      expires_at: invites.expires_at,
      accepted_at: invites.accepted_at,
      workspace_name: workspaces.name,
      workspace_slug: workspaces.slug,
    })
    .from(invites)
    .innerJoin(workspaces, eq(invites.workspace_id, workspaces.id))
    .where(eq(invites.token, token))
    .limit(1);
  return row ?? null;
}

/**
 * Accept an invite as the signed-in user. If the user signed in with an email, it must match
 * the invited email. Existing members keep their current role.
 */
export async function acceptInvite(
  actor: Actor & { email?: string | null },
  token: string,
  database: DB = defaultDb(),
) {
  return database.transaction(async (tx) => {
    const [inv] = await tx.select().from(invites).where(eq(invites.token, token)).for("update").limit(1);
    if (!inv) throw new AppError("NOT_FOUND", "Invite not found");
    if (inv.accepted_at) throw new AppError("CONFLICT", "This invite has already been used");
    if (inv.expires_at.getTime() < Date.now()) throw new AppError("BAD_REQUEST", "This invite has expired");
    if (actor.email && actor.email.toLowerCase() !== inv.email.toLowerCase()) {
      throw new AppError("FORBIDDEN", `This invite was sent to ${inv.email}. Sign in with that email.`);
    }
    const [existing] = await tx
      .select()
      .from(members)
      .where(and(eq(members.workspace_id, inv.workspace_id), eq(members.user_id, actor.userId)))
      .limit(1);
    let memberId = existing?.id;
    if (!existing) {
      const [m] = await tx
        .insert(members)
        .values({ workspace_id: inv.workspace_id, user_id: actor.userId, role: inv.role })
        .returning();
      memberId = m.id;
      await audit(
        {
          workspaceId: inv.workspace_id,
          actorId: actor.userId,
          action: "member.added",
          target: { type: "member", id: m.id },
          payload: { user_id: actor.userId, role: inv.role, via: "invite", invite_id: inv.id },
        },
        tx,
      );
    }
    await tx
      .update(invites)
      .set({ accepted_at: new Date(), accepted_by: actor.userId })
      .where(eq(invites.id, inv.id));
    await audit(
      {
        workspaceId: inv.workspace_id,
        actorId: actor.userId,
        action: "invite.accepted",
        target: { type: "invite", id: inv.id },
        payload: { already_member: Boolean(existing) },
      },
      tx,
    );
    const [ws] = await tx.select().from(workspaces).where(eq(workspaces.id, inv.workspace_id));
    return { workspace: ws, memberId: memberId! };
  });
}

export async function listMembers(workspaceId: string, database: DB = defaultDb()) {
  const rows = await database.execute<{
    id: string;
    user_id: string;
    role: Role;
    created_at: string;
    email: string | null;
    phone: string | null;
  }>(sql`
    select m.id, m.user_id, m.role::text as role, m.created_at, u.email, u.phone
    from members m left join auth.users u on u.id = m.user_id
    where m.workspace_id = ${workspaceId}
    order by m.created_at asc`);
  return Array.from(rows);
}

export async function listPendingInvites(workspaceId: string, database: DB = defaultDb()) {
  return database
    .select()
    .from(invites)
    .where(and(eq(invites.workspace_id, workspaceId), sql`${invites.accepted_at} is null`, sql`${invites.expires_at} > now()`))
    .orderBy(asc(invites.created_at));
}

async function lockedOwnerCount(tx: DB, workspaceId: string): Promise<number> {
  const rows = await tx
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.workspace_id, workspaceId), eq(members.role, "owner")))
    .for("update");
  return rows.length;
}

/** Change a member's role. Owners can only be granted/revoked by owners; one owner must remain. */
export async function changeMemberRole(
  actor: Actor,
  workspaceId: string,
  memberId: string,
  raw: unknown,
  database: DB = defaultDb(),
) {
  const { role } = changeRoleInput.parse(raw);
  return database.transaction(async (tx) => {
    const t = tx as unknown as DB;
    const me = await actorMember(t, workspaceId, actor.userId);
    if (!can(me, "manage_members")) throw new AppError("FORBIDDEN", "Only owners and admins can change roles");
    const [target] = await tx
      .select()
      .from(members)
      .where(and(eq(members.id, memberId), eq(members.workspace_id, workspaceId)))
      .limit(1);
    if (!target) throw new AppError("NOT_FOUND", "Member not found");
    if (target.role === role) return target;
    if (!canAssignRole(me.role, role) || (target.role === "owner" && me.role !== "owner")) {
      throw new AppError("FORBIDDEN", "Only an owner can grant or remove the owner role");
    }
    if (target.role === "owner" && (await lockedOwnerCount(t, workspaceId)) <= 1) {
      throw new AppError("CONFLICT", "A workspace needs at least one owner");
    }
    const [updated] = await tx.update(members).set({ role }).where(eq(members.id, memberId)).returning();
    await audit(
      {
        workspaceId,
        actorId: actor.userId,
        action: "member.role_changed",
        target: { type: "member", id: memberId },
        payload: { user_id: target.user_id, from: target.role, to: role },
      },
      tx,
    );
    return updated;
  });
}

/** Remove a member. Owners cannot be removed (demote them first, keeping at least one owner). */
export async function removeMember(
  actor: Actor,
  workspaceId: string,
  memberId: string,
  database: DB = defaultDb(),
) {
  return database.transaction(async (tx) => {
    const me = await actorMember(tx as unknown as DB, workspaceId, actor.userId);
    if (!can(me, "manage_members")) throw new AppError("FORBIDDEN", "Only owners and admins can remove members");
    const [target] = await tx
      .select()
      .from(members)
      .where(and(eq(members.id, memberId), eq(members.workspace_id, workspaceId)))
      .limit(1);
    if (!target) throw new AppError("NOT_FOUND", "Member not found");
    if (target.role === "owner") {
      throw new AppError("CONFLICT", "Owners can't be removed. Change their role first.");
    }
    await tx.delete(members).where(eq(members.id, memberId));
    await audit(
      {
        workspaceId,
        actorId: actor.userId,
        action: "member.removed",
        target: { type: "member", id: memberId },
        payload: { user_id: target.user_id, role: target.role },
      },
      tx,
    );
  });
}

/** Revoke a pending invite. */
export async function revokeInvite(
  actor: Actor,
  workspaceId: string,
  inviteId: string,
  database: DB = defaultDb(),
) {
  return database.transaction(async (tx) => {
    const me = await actorMember(tx as unknown as DB, workspaceId, actor.userId);
    if (!can(me, "manage_members")) throw new AppError("FORBIDDEN", "Only owners and admins can revoke invites");
    const deleted = await tx
      .delete(invites)
      .where(and(eq(invites.id, inviteId), eq(invites.workspace_id, workspaceId), sql`${invites.accepted_at} is null`))
      .returning({ id: invites.id, email: invites.email });
    if (!deleted[0]) throw new AppError("NOT_FOUND", "Invite not found");
    await audit(
      {
        workspaceId,
        actorId: actor.userId,
        action: "invite.revoked",
        target: { type: "invite", id: inviteId },
        payload: { email: deleted[0].email },
      },
      tx,
    );
  });
}
