/** Prompt 20: AI rate limits, workspace export, soft delete, restore and purge. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import JSZip from "jszip";
import * as s from "@/db/schema";
import { assertAiRateLimit, hit, pruneRateLimits } from "@/lib/server/rate-limit";
import { exportWorkspaceData, purgeDeletedWorkspaces, restoreWorkspace, softDeleteWorkspace } from "@/lib/server/workspace-lifecycle";
import { listWorkspacesForUser } from "@/lib/server/workspaces";
import { createSeries } from "@/lib/server/series";
import { memoryStorage } from "@/lib/server/storage";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

const DAY = 86_400_000;

describe.skipIf(!hasTestDb)("hardening", () => {
  let ctx: ReturnType<typeof testClient>;
  let owner: string;
  let writer: string;
  let ws: typeof s.workspaces.$inferSelect;
  const store = memoryStorage();

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    owner = await createAuthUser(ctx.client, "owner@hard.test");
    writer = await createAuthUser(ctx.client, "writer@hard.test");
    [ws] = await ctx.db.insert(s.workspaces).values({ name: "Masala Reels", slug: "masala" }).returning();
    await ctx.db.insert(s.members).values([
      { workspace_id: ws.id, user_id: owner, role: "owner" },
      { workspace_id: ws.id, user_id: writer, role: "writer" },
    ]);
    await createSeries({ userId: owner }, ws, { concept: "Ek chaiwala CEO banta hai, purane dushman se badla", genre: "underdog_rise", language: "hi" }, ctx.db);
    const key = `ws/${ws.id}/uploads/a1/clip.mp4`;
    await store.put(key, Buffer.from("fake-mp4"), "video/mp4");
    await ctx.db.insert(s.mediaAssets).values({ workspace_id: ws.id, kind: "video", storage_key: key, mime: "video/mp4", bytes: 8 });
    const [consent] = await ctx.db
      .insert(s.consentRecords)
      .values({ workspace_id: ws.id, type: "voice", subject_name: "Asha", scope: { languages: ["hi"], uses: ["clone_voice", "tts_in_series"] }, signed_at: new Date() })
      .returning();
    await store.put(`ws/${ws.id}/voices/v1/sample.wav`, Buffer.from("wav"), "audio/wav");
    await ctx.db.insert(s.voices).values({ workspace_id: ws.id, provider: "sarvam", provider_voice_id: "clone-1", display_name: "Asha", language: "hi", is_cloned: true, consent_record_id: consent.id, sample_key: `ws/${ws.id}/voices/v1/sample.wav` });
  });

  afterAll(async () => {
    await ctx?.client.end();
  });

  describe("AI rate limits", () => {
    it("counts hits per fixed hourly window", async () => {
      const now = new Date("2026-12-23T10:15:00Z");
      expect(await hit("t:a", 3_600_000, ctx.db, now)).toBe(1);
      expect(await hit("t:a", 3_600_000, ctx.db, new Date("2026-12-23T10:59:00Z"))).toBe(2);
      expect(await hit("t:a", 3_600_000, ctx.db, new Date("2026-12-23T11:00:00Z"))).toBe(1);
    });

    it("blocks a user past the hourly limit, then the workspace", async () => {
      process.env.AI_RATE_LIMIT_USER_PER_HOUR = "2";
      process.env.AI_RATE_LIMIT_WORKSPACE_PER_HOUR = "3";
      const now = new Date("2026-12-23T12:00:00Z");
      try {
        await assertAiRateLimit({ userId: owner, workspaceId: ws.id }, ctx.db, now);
        await assertAiRateLimit({ userId: owner, workspaceId: ws.id }, ctx.db, now);
        await expect(assertAiRateLimit({ userId: owner, workspaceId: ws.id }, ctx.db, now)).rejects.toMatchObject({ code: "RATE_LIMITED" });
        // A second user still gets in until the workspace cap.
        await assertAiRateLimit({ userId: writer, workspaceId: ws.id }, ctx.db, now);
        await expect(assertAiRateLimit({ userId: writer, workspaceId: ws.id }, ctx.db, now)).rejects.toMatchObject({ code: "RATE_LIMITED", message: expect.stringMatching(/workspace/) });
      } finally {
        delete process.env.AI_RATE_LIMIT_USER_PER_HOUR;
        delete process.env.AI_RATE_LIMIT_WORKSPACE_PER_HOUR;
      }
    });

    it("prunes old windows", async () => {
      await pruneRateLimits(ctx.db, new Date("2026-12-26T00:00:00Z"));
      expect(await ctx.db.select().from(s.rateLimits)).toHaveLength(0);
    });
  });

  describe("export", () => {
    it("is owner-only", async () => {
      await expect(exportWorkspaceData({ workspaceId: ws.id, userId: writer }, { database: ctx.db, storage: store })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("builds a ZIP with every table and the media files", async () => {
      const out = await exportWorkspaceData({ workspaceId: ws.id, userId: owner }, { database: ctx.db, storage: store });
      expect(out.key).toMatch(new RegExp(`^ws/${ws.id}/exports/.+\\.zip$`));
      const zip = await JSZip.loadAsync(store.objects.get(out.key)!);
      const names = Object.keys(zip.files);
      expect(names).toEqual(expect.arrayContaining(["workspace.json", "README.txt", "data/series.json", "data/members.json", "data/consent_records.json", "data/voices.json", "media/uploads/a1/clip.mp4"]));
      expect(names.some((n) => n.includes("rate_limits"))).toBe(false);
      expect(await zip.file("media/uploads/a1/clip.mp4")!.async("string")).toBe("fake-mp4");
      const series = JSON.parse(await zip.file("data/series.json")!.async("string"));
      expect(series[0].concept).toMatch(/chaiwala/);
      const [a] = await ctx.db.select().from(s.auditLog).where(eq(s.auditLog.action, "workspace.export"));
      expect(a.workspace_id).toBe(ws.id);
    });
  });

  describe("delete, restore, purge", () => {
    it("only the owner can delete, and must type the slug", async () => {
      await expect(softDeleteWorkspace({ workspaceId: ws.id, userId: writer }, "masala", ctx.db)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(softDeleteWorkspace({ workspaceId: ws.id, userId: owner }, "Masala Reels", ctx.db)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    });

    it("soft-deletes: hidden from lists and RLS, purge 30 days later", async () => {
      const now = new Date("2026-12-23T00:00:00Z");
      const out = await softDeleteWorkspace({ workspaceId: ws.id, userId: owner }, "masala", ctx.db, now);
      expect(out.purge_after).toBe(new Date(now.getTime() + 30 * DAY).toISOString());
      expect(await listWorkspacesForUser(owner, ctx.db)).toHaveLength(0);
      const r = await ctx.client.begin(async (tx) => {
        await tx`select set_config('request.jwt.claim.sub', ${owner}, true)`;
        return tx<{ m: boolean }[]>`select public.is_member(${ws.id}::uuid) as m`;
      });
      expect(r[0].m).toBe(false);
    });

    it("admin can restore before the purge", async () => {
      expect(await restoreWorkspace(ws.id, owner, ctx.db)).toEqual({ restored: true });
      expect(await listWorkspacesForUser(owner, ctx.db)).toHaveLength(1);
      expect(await restoreWorkspace(ws.id, owner, ctx.db)).toEqual({ restored: false });
    });

    it("purge leaves workspaces alone until their date, then removes rows and files", async () => {
      const now = new Date("2026-12-23T00:00:00Z");
      await softDeleteWorkspace({ workspaceId: ws.id, userId: owner }, "masala", ctx.db, now);
      expect((await purgeDeletedWorkspaces({ database: ctx.db, storage: store, now: new Date(now.getTime() + 29 * DAY) })).purged).toEqual([]);
      const before = store.objects.size;
      const out = await purgeDeletedWorkspaces({ database: ctx.db, storage: store, now: new Date(now.getTime() + 31 * DAY) });
      expect(out.purged).toEqual([ws.id]);
      expect(await ctx.db.select().from(s.workspaces).where(eq(s.workspaces.id, ws.id))).toHaveLength(0);
      expect(await ctx.db.select().from(s.series)).toHaveLength(0);
      expect(await ctx.db.select().from(s.voices)).toHaveLength(0);
      expect([...store.objects.keys()].filter((k) => k.startsWith(`ws/${ws.id}/uploads`) || k.startsWith(`ws/${ws.id}/voices`))).toEqual([]);
      expect(store.objects.size).toBe(before - 2);
      const [a] = await ctx.db.select().from(s.auditLog).where(eq(s.auditLog.action, "workspace.purge"));
      expect(a).toMatchObject({ workspace_id: null, target_id: ws.id, payload: { slug: "masala", objects_deleted: 2 } });
    });
  });
});
