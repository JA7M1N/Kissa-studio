import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import * as s from "@/db/schema";
import {
  acceptInvite,
  changeMemberRole,
  createInvite,
  createWorkspace,
  listWorkspacesForUser,
  removeMember,
  revokeInvite,
} from "@/lib/server/workspaces";
import { requireCapability, requireRole } from "@/lib/server/authz";
import { AppError } from "@/lib/app-error";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

describe.skipIf(!hasTestDb)("workspaces, invites, members", () => {
  let ctx: ReturnType<typeof testClient>;
  let owner: string, writer: string, admin: string;
  let wsId: string;

  const auditActions = async () =>
    (await ctx.db.select().from(s.auditLog).where(eq(s.auditLog.workspace_id, wsId))).map((r) => r.action);

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    owner = await createAuthUser(ctx.client, "owner@test.local");
    writer = await createAuthUser(ctx.client, "writer@test.local");
    admin = await createAuthUser(ctx.client, "admin@test.local");
  });
  afterAll(async () => {
    await ctx?.client.end();
  });

  it("creates a workspace with the creator as owner", async () => {
    const ws = await createWorkspace(
      { userId: owner },
      { name: "Kahani Films", slug: "kahani-films", primary_language: "hi", studio_type: "production_house" },
      ctx.db,
    );
    wsId = ws.id;
    expect(ws.settings.default_language).toBe("hi");
    const list = await listWorkspacesForUser(owner, ctx.db);
    expect(list).toEqual([{ id: ws.id, name: "Kahani Films", slug: "kahani-films", role: "owner" }]);
    expect(await auditActions()).toEqual(expect.arrayContaining(["workspace.created", "member.added"]));
  });

  it("rejects a duplicate or reserved slug", async () => {
    const dup = await createWorkspace(
      { userId: writer },
      { name: "Other", slug: "kahani-films", primary_language: "hi", studio_type: "agency" },
      ctx.db,
    ).catch((e) => e);
    expect(dup).toBeInstanceOf(AppError);
    expect(dup.code).toBe("CONFLICT");
    await expect(
      createWorkspace({ userId: writer }, { name: "X", slug: "login", primary_language: "hi", studio_type: "agency" }, ctx.db),
    ).rejects.toThrow();
  });

  it("invites and accepts a writer", async () => {
    const inv = await createInvite({ userId: owner }, wsId, { email: "Writer@Test.local", role: "writer" }, ctx.db);
    expect(inv.email).toBe("writer@test.local");
    const wrongUser = await acceptInvite({ userId: admin, email: "admin@test.local" }, inv.token, ctx.db).catch((e) => e);
    expect(wrongUser.code).toBe("FORBIDDEN");
    const { workspace } = await acceptInvite({ userId: writer, email: "writer@test.local" }, inv.token, ctx.db);
    expect(workspace.id).toBe(wsId);
    const again = await acceptInvite({ userId: writer, email: "writer@test.local" }, inv.token, ctx.db).catch((e) => e);
    expect(again.code).toBe("CONFLICT");
    expect(await auditActions()).toEqual(expect.arrayContaining(["invite.created", "invite.accepted"]));
  });

  it("rejects expired invites", async () => {
    const inv = await createInvite({ userId: owner }, wsId, { email: "late@test.local", role: "viewer" }, ctx.db);
    await ctx.db.update(s.invites).set({ expires_at: new Date(Date.now() - 1000) }).where(eq(s.invites.id, inv.id));
    const late = await createAuthUser(ctx.client, "late@test.local");
    const err = await acceptInvite({ userId: late, email: "late@test.local" }, inv.token, ctx.db).catch((e) => e);
    expect(err.code).toBe("BAD_REQUEST");
    await revokeInvite({ userId: owner }, wsId, inv.id, ctx.db);
    expect(await auditActions()).toContain("invite.revoked");
  });

  it("a writer cannot open billing or member settings (403)", async () => {
    const e1 = await requireCapability(wsId, "manage_billing", { userId: writer, database: ctx.db }).catch((e) => e);
    const e2 = await requireCapability(wsId, "manage_members", { userId: writer, database: ctx.db }).catch((e) => e);
    expect(e1.httpStatus).toBe(403);
    expect(e2.httpStatus).toBe(403);
    const e3 = await createInvite({ userId: writer }, wsId, { email: "z@test.local", role: "viewer" }, ctx.db).catch((e) => e);
    expect(e3.httpStatus).toBe(403);
    const ok = await requireRole(wsId, "writer", { userId: writer, database: ctx.db });
    expect(ok.role).toBe("writer");
  });

  it("non-members get 404, not 403", async () => {
    const stranger = await createAuthUser(ctx.client, "stranger@test.local");
    const e = await requireCapability(wsId, "view", { userId: stranger, database: ctx.db }).catch((e) => e);
    expect(e.httpStatus).toBe(404);
  });

  it("changes roles with owner rules and keeps at least one owner", async () => {
    const inv = await createInvite({ userId: owner }, wsId, { email: "admin@test.local", role: "admin" }, ctx.db);
    await acceptInvite({ userId: admin, email: "admin@test.local" }, inv.token, ctx.db);
    const [writerM] = await ctx.db.select().from(s.members).where(and(eq(s.members.workspace_id, wsId), eq(s.members.user_id, writer)));
    const [ownerM] = await ctx.db.select().from(s.members).where(and(eq(s.members.workspace_id, wsId), eq(s.members.user_id, owner)));

    const promoted = await changeMemberRole({ userId: admin }, wsId, writerM.id, { role: "head_writer" }, ctx.db);
    expect(promoted.role).toBe("head_writer");

    const adminToOwner = await changeMemberRole({ userId: admin }, wsId, writerM.id, { role: "owner" }, ctx.db).catch((e) => e);
    expect(adminToOwner.code).toBe("FORBIDDEN");

    const demoteLast = await changeMemberRole({ userId: owner }, wsId, ownerM.id, { role: "admin" }, ctx.db).catch((e) => e);
    expect(demoteLast.code).toBe("CONFLICT");

    const removeOwner = await removeMember({ userId: admin }, wsId, ownerM.id, ctx.db).catch((e) => e);
    expect(removeOwner.code).toBe("CONFLICT");

    await removeMember({ userId: owner }, wsId, writerM.id, ctx.db);
    const actions = await auditActions();
    expect(actions).toEqual(expect.arrayContaining(["member.role_changed", "member.removed"]));
  });

  it("every membership change is in audit_log", async () => {
    const actions = await auditActions();
    const added = actions.filter((a) => a === "member.added").length;
    expect(added).toBe(3); // owner (create), writer (invite), admin (invite)
    expect(actions.filter((a) => a === "member.role_changed")).toHaveLength(1);
    expect(actions.filter((a) => a === "member.removed")).toHaveLength(1);
  });
});
