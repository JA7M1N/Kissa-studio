/** Script editor services: versions, ai share, restore, comments, workflow, locks, review links. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { createSeries } from "@/lib/server/series";
import { saveVersion } from "@/lib/server/scripts";
import {
  acquireLock,
  addComment,
  createReviewLink,
  guestComment,
  listComments,
  listNotifications,
  listVersions,
  markNotificationsRead,
  restoreVersion,
  reviewPack,
  rewriteSelection,
  saveHumanVersion,
  transition,
  type Actor,
} from "@/lib/server/editor";
import { createGateway } from "@/lib/server/llm/gateway";
import { dbUsageStore } from "@/lib/server/llm/store";
import { parsePricing } from "@/lib/server/llm/pricing";
import { structuredVia } from "@/lib/server/llm/providers/base";
import type { GenerateResult, LLMProvider, ProviderRequest } from "@/lib/server/llm/types";
import type { Block, ScriptContent } from "@/lib/schemas/script";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

const line = (i: number): Block => ({ id: `d${i}`, type: "dialogue", character: "Meera", text: `यह लाइन नंबर ${i} है और इसमें कुछ शब्द हैं` });
const AI: Block[] = [{ id: "s", type: "scene", text: "INT. HAVELI - NIGHT" }, { id: "h", type: "hook_marker" }, ...Array.from({ length: 10 }, (_, i) => line(i)), { id: "c", type: "cliffhanger_marker" }];

describe.skipIf(!hasTestDb)("script editor", () => {
  let ctx: ReturnType<typeof testClient>;
  let hw: Actor, writer: Actor, reviewer: Actor;
  let seriesId: string, epId: string;

  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    const blocks = JSON.parse(req.messages[0].content.split("Blocks:\n")[1].split("\nReturn")[0]) as Block[];
    const body = { blocks: blocks.map((b) => (b.type === "dialogue" ? { ...b, text: "छोटा!" } : b)) };
    return { text: JSON.stringify(body), inputTokens: 10, outputTokens: 10, provider: "anthropic", model: req.model, latencyMs: 1 };
  }
  const provider: LLMProvider = { id: "anthropic", generate, generateStructured: (r, sc) => structuredVia(generate, r, sc) };
  const gw = () => createGateway({ providers: { anthropic: provider, openai: { ...provider, id: "openai" } }, store: dbUsageStore(ctx.db), pricing: () => parsePricing({ models: [] }, 88) });

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    const [a, b, c] = [await createAuthUser(ctx.client, "hw@test.local"), await createAuthUser(ctx.client, "w@test.local"), await createAuthUser(ctx.client, "client@test.local")];
    const [ws] = await ctx.db.insert(s.workspaces).values({ name: "W", slug: "editor-ws" }).returning();
    await ctx.db.insert(s.members).values([
      { workspace_id: ws.id, user_id: a, role: "head_writer" },
      { workspace_id: ws.id, user_id: b, role: "writer" },
      { workspace_id: ws.id, user_id: c, role: "reviewer" },
    ]);
    hw = { workspaceId: ws.id, userId: a, role: "head_writer" };
    writer = { workspaceId: ws.id, userId: b, role: "writer" };
    reviewer = { workspaceId: ws.id, userId: c, role: "reviewer" };
    seriesId = (await createSeries({ userId: a }, ws, { concept: "Haveli secrets", genre: "revenge", language: "hi" }, ctx.db)).id;
    const [ep] = await ctx.db.insert(s.episodes).values({ series_id: seriesId, number: 1, status: "draft", assignee_id: b }).returning();
    epId = ep.id;
    await saveVersion(ctx.db, { episodeId: epId, content: { blocks: AI, language: "hi", script: "Deva", est_total_ms: 1 }, authorId: null, source: "ai", aiSharePct: 100, metadata: {} });
  });
  afterAll(async () => ctx?.client.end());

  it("saving after changing 30% of lines records ai_share_pct around 70", async () => {
    const edited = AI.map((b, i) => (b.type === "dialogue" && i < 5 ? { ...b, text: "बिलकुल नया संवाद जो लेखक ने खुद लिखा, एकदम अलग शब्दों में यहाँ" } : b));
    const [ep] = await ctx.db.select().from(s.episodes).where(eq(s.episodes.id, epId));
    const v = await saveHumanVersion(writer, epId, { blocks: edited, base_version_id: ep.current_version_id }, ctx.db);
    expect(v.version_no).toBe(2);
    expect(v.source).toBe("mixed");
    expect(v.ai_share_pct).toBeGreaterThanOrEqual(62);
    expect(v.ai_share_pct).toBeLessThanOrEqual(78);
    expect((v.content as ScriptContent).est_total_ms).toBeGreaterThan(0);
  });

  it("refuses a stale base version unless forced", async () => {
    const [v1] = (await listVersions(hw.workspaceId, epId, ctx.db)).slice(-1);
    const err = await saveHumanVersion(writer, epId, { blocks: AI, base_version_id: v1.id }, ctx.db).catch((e) => e);
    expect(err.code).toBe("CONFLICT");
    const forced = await saveHumanVersion(writer, epId, { blocks: AI, base_version_id: v1.id, force: true }, ctx.db);
    expect(forced.ai_share_pct).toBe(100);
  });

  it("restore creates a new version and keeps history", async () => {
    const before = await listVersions(hw.workspaceId, epId, ctx.db);
    const v2 = before.find((v) => v.version_no === 2)!;
    const r = await restoreVersion(writer, epId, v2.id, ctx.db);
    const after = await listVersions(hw.workspaceId, epId, ctx.db);
    expect(after).toHaveLength(before.length + 1);
    expect(r.label).toBe("Restored from v2");
    expect(r.ai_share_pct).toBe(v2.ai_share_pct);
  });

  it("reviewers comment but cannot edit; mentions notify", async () => {
    expect((await saveHumanVersion(reviewer, epId, { blocks: AI }, ctx.db).catch((e) => e)).code).toBe("FORBIDDEN");
    const c = await addComment(reviewer, epId, { body: "Too long?", block_id: "d1", quote: "यह लाइन", mentions: [hw.userId] }, ctx.db);
    await addComment(hw, epId, { body: "Agreed", parent_id: c.id }, ctx.db);
    const list = await listComments(hw.workspaceId, epId, ctx.db);
    expect(list.map((x) => x.body)).toEqual(["Too long?", "Agreed"]);
    const notes = await listNotifications(hw.workspaceId, hw.userId, ctx.db);
    expect(notes[0]).toMatchObject({ kind: "mention" });
    await markNotificationsRead(hw.workspaceId, hw.userId, { all: true }, ctx.db);
    expect((await listNotifications(hw.workspaceId, hw.userId, ctx.db)).every((n) => n.read_at)).toBe(true);
  });

  it("only one editor holds the lock; takeover is audited", async () => {
    await acquireLock(writer, epId, {}, ctx.db);
    const err = await acquireLock(hw, epId, {}, ctx.db).catch((e) => e);
    expect(err.code).toBe("CONFLICT");
    expect((await saveHumanVersion(hw, epId, { blocks: AI }, ctx.db).catch((e) => e)).code).toBe("CONFLICT");
    await acquireLock(hw, epId, { takeover: true }, ctx.db);
    const audits = await ctx.db.select().from(s.auditLog).where(eq(s.auditLog.action, "script.lock_takeover"));
    expect(audits).toHaveLength(1);
    expect((await saveHumanVersion(writer, epId, { blocks: AI }, ctx.db).catch((e) => e)).code).toBe("CONFLICT");
  });

  it("selection rewrite returns a suggestion without saving", async () => {
    const before = (await listVersions(hw.workspaceId, epId, ctx.db)).length;
    const r = await rewriteSelection(hw, epId, { block_ids: ["d1", "d2"], preset: "shorter", blocks: AI }, { gateway: gw(), database: ctx.db });
    expect(r.suggestion.map((b) => b.id)).toEqual(["d1", "d2"]);
    expect(r.suggestion.every((b) => b.type === "dialogue" && b.text === "छोटा!")).toBe(true);
    expect((await listVersions(hw.workspaceId, epId, ctx.db)).length).toBe(before);
  });

  it("workflow: submit, request changes, approve locks the episode, reopen unlocks", async () => {
    expect((await transition(reviewer, epId, { action: "submit" }, ctx.db).catch((e) => e)).code).toBe("FORBIDDEN");
    expect((await transition(writer, epId, { action: "submit" }, ctx.db)).status).toBe("in_review");
    expect((await transition(writer, epId, { action: "approve" }, ctx.db).catch((e) => e)).code).toBe("FORBIDDEN");
    expect((await transition(hw, epId, { action: "request_changes" }, ctx.db).catch((e) => e)).code).toBe("BAD_REQUEST");
    expect((await transition(hw, epId, { action: "request_changes", comment: "Sharper hook" }, ctx.db)).status).toBe("draft");
    expect((await listNotifications(writer.workspaceId, writer.userId, ctx.db)).map((n) => n.kind)).toContain("changes_requested");
    await transition(writer, epId, { action: "submit" }, ctx.db);
    const versions = await listVersions(hw.workspaceId, epId, ctx.db);
    const approved = await transition(hw, epId, { action: "approve", version_id: versions[1].id }, ctx.db);
    expect(approved).toEqual({ status: "approved", current_version_id: versions[1].id });
    expect((await saveHumanVersion(hw, epId, { blocks: AI }, ctx.db).catch((e) => e)).code).toBe("CONFLICT");
    expect((await transition(hw, epId, { action: "reopen" }, ctx.db)).status).toBe("draft");
    await transition(hw, epId, { action: "approve" }, ctx.db);
    const actions = (await ctx.db.select().from(s.auditLog)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["episode.submit", "episode.request_changes", "episode.approve", "episode.reopen"]));
  });

  it("review link shows approved scripts, takes guest comments and expires", async () => {
    expect((await createReviewLink(writer, seriesId, { expires_in_days: 7, episodes: [epId] }, ctx.db).catch((e) => e)).code).toBe("FORBIDDEN");
    const link = await createReviewLink(hw, seriesId, { expires_in_days: 7, episodes: [epId] }, ctx.db);
    const pack = await reviewPack(link.token, ctx.db);
    expect(pack.episodes).toHaveLength(1);
    expect(pack.episodes[0].content.blocks.length).toBeGreaterThan(3);
    await guestComment(link.token, { name: "Client", email: "c@brand.in", episode_id: epId, block_id: "d3", quote: "x", body: "Love it" }, ctx.db);
    const list = await listComments(hw.workspaceId, epId, ctx.db);
    expect(list.at(-1)).toMatchObject({ author_id: null, body: "Love it", guest: { name: "Client", email: "c@brand.in" } });
    expect((await listNotifications(hw.workspaceId, hw.userId, ctx.db))[0].kind).toBe("guest_comment");
    // the raw token is not stored
    const [row] = await ctx.db.select().from(s.reviewLinks).where(eq(s.reviewLinks.id, link.id));
    expect(row.token_hash).not.toBe(link.token);
    await ctx.db.update(s.reviewLinks).set({ expires_at: new Date(Date.now() - 1000) }).where(eq(s.reviewLinks.id, link.id));
    const err = await reviewPack(link.token, ctx.db).catch((e) => e);
    expect(err.httpStatus).toBe(410);
    expect((await reviewPack("nope-not-a-real-token-at-all", ctx.db).catch((e) => e)).httpStatus).toBe(404);
  });
});
