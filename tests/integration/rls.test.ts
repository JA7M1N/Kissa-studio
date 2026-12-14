/**
 * Proves Row Level Security isolates workspaces. Each query runs as the Supabase
 * `authenticated` role with a JWT subject, exactly like a request from the anon-key client.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type postgres from "postgres";
import * as s from "@/db/schema";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

describe.skipIf(!hasTestDb)("RLS: cross-workspace isolation", () => {
  let ctx: ReturnType<typeof testClient>;
  let userA: string, userB: string, outsider: string;
  let wsA: string, wsB: string, seriesB: string, episodeB: string;

  /** Run `fn` as an authenticated Supabase user (or anon when userId is null). */
  async function asUser<T>(userId: string | null, fn: (sql: postgres.TransactionSql) => Promise<T>) {
    return ctx.client.begin(async (tx) => {
      await tx.unsafe(`set local role ${userId ? "authenticated" : "anon"}`);
      await tx`select set_config('request.jwt.claims', ${JSON.stringify(userId ? { sub: userId, role: "authenticated" } : { role: "anon" })}, true)`;
      return fn(tx);
    }) as Promise<T>;
  }

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    const { db, client } = ctx;
    userA = await createAuthUser(client, "a@test.local");
    userB = await createAuthUser(client, "b@test.local");
    outsider = await createAuthUser(client, "x@test.local");
    const [a] = await db.insert(s.workspaces).values({ name: "A", slug: "ws-a" }).returning();
    const [b] = await db.insert(s.workspaces).values({ name: "B", slug: "ws-b" }).returning();
    wsA = a.id;
    wsB = b.id;
    await db.insert(s.members).values([
      { workspace_id: wsA, user_id: userA, role: "owner" },
      { workspace_id: wsB, user_id: userB, role: "writer" },
    ]);
    await db.insert(s.series).values({ workspace_id: wsA, title: "A series", language: "hi" });
    const [sb] = await db.insert(s.series).values({ workspace_id: wsB, title: "B series", language: "hi" }).returning();
    seriesB = sb.id;
    const [eb] = await db.insert(s.episodes).values({ series_id: seriesB, number: 1 }).returning();
    episodeB = eb.id;
    await db.insert(s.scriptVersions).values({
      episode_id: episodeB, version_no: 1, content: { blocks: [] }, language: "hi", source: "ai",
    });
    await db.insert(s.characters).values({ series_id: seriesB, name_native: "राज", name_roman: "Raj" });
    await db.insert(s.auditLog).values({ workspace_id: wsB, action: "test" });
    await db.insert(s.llmCalls).values({ workspace_id: wsB, feature: "f", provider: "p", model: "m", status: "ok" });
    await db.insert(s.voices).values({ provider: "sarvam", provider_voice_id: "g", display_name: "Global", language: "hi" });
  });
  afterAll(async () => {
    await ctx?.client.end();
  });

  it("every public table has RLS enabled", async () => {
    const rows = await ctx.client<{ tablename: string }[]>`
      select tablename from pg_tables where schemaname = 'public' and not rowsecurity`;
    expect(rows.map((r) => r.tablename)).toEqual([]);
  });

  it("a user sees only their own workspace", async () => {
    const rows = await asUser(userA, (tx) => tx`select id from workspaces`);
    expect(rows.map((r) => r.id)).toEqual([wsA]);
  });

  it("fetching another workspace's series by id returns 0 rows", async () => {
    const rows = await asUser(userA, (tx) => tx`select * from series where id = ${seriesB}`);
    expect(rows).toHaveLength(0);
  });

  it("cross-workspace reads through joins return 0 rows (episodes, versions, characters)", async () => {
    await asUser(userA, async (tx) => {
      expect(await tx`select * from episodes where id = ${episodeB}`).toHaveLength(0);
      expect(await tx`select * from script_versions where episode_id = ${episodeB}`).toHaveLength(0);
      expect(await tx`select * from characters where series_id = ${seriesB}`).toHaveLength(0);
      expect(await tx`select * from members where workspace_id = ${wsB}`).toHaveLength(0);
    });
  });

  it("members can read their own workspace's rows", async () => {
    await asUser(userB, async (tx) => {
      expect(await tx`select * from series where id = ${seriesB}`).toHaveLength(1);
      expect(await tx`select * from episodes where id = ${episodeB}`).toHaveLength(1);
      expect(await tx`select * from script_versions where episode_id = ${episodeB}`).toHaveLength(1);
      expect(await tx`select * from characters where series_id = ${seriesB}`).toHaveLength(1);
    });
  });

  it("a writer cannot read owner/admin-only tables (audit_log, llm_calls)", async () => {
    await asUser(userB, async (tx) => {
      expect(await tx`select * from audit_log`).toHaveLength(0);
      expect(await tx`select * from llm_calls`).toHaveLength(0);
    });
  });

  it("a non-member sees nothing but the global voice library", async () => {
    await asUser(outsider, async (tx) => {
      expect(await tx`select * from workspaces`).toHaveLength(0);
      expect(await tx`select * from series`).toHaveLength(0);
      expect(await tx`select * from voices`).toHaveLength(1);
    });
  });

  it("anonymous (no session) sees nothing", async () => {
    const rows = await asUser(null, (tx) => tx`select * from series`).catch((e) => e);
    // anon has no SELECT grant: either an error or zero rows is acceptable isolation.
    if (Array.isArray(rows)) expect(rows).toHaveLength(0);
    else expect(String(rows.message)).toMatch(/permission denied/);
  });

  it("clients cannot write directly, even to their own workspace", async () => {
    const err = await asUser(userA, (tx) => tx`insert into series (workspace_id, language) values (${wsA}, 'hi')`).catch((e) => e);
    expect(String(err?.message)).toMatch(/permission denied|row-level security/);
    const upd = await asUser(userA, (tx) => tx`update members set role = 'viewer' where workspace_id = ${wsA}`).catch((e) => e);
    if (Array.isArray(upd)) expect(upd).toHaveLength(0);
    else expect(String(upd.message)).toMatch(/permission denied|row-level security/);
  });
});
