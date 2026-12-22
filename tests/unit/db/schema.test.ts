import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { seed } from "@/db/seed";
import { createAuthUser, hasTestDb, resetTestDb, testClient, TEST_DB_URL } from "../../helpers/db";

describe.skipIf(!hasTestDb)("database schema", () => {
  let ctx: ReturnType<typeof testClient>;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
  });
  afterAll(async () => {
    await ctx?.client.end();
  });

  it("enables pgcrypto and vector", async () => {
    const rows = await ctx.client<{ extname: string }[]>`select extname from pg_extension`;
    const names = rows.map((r) => r.extname);
    expect(names).toContain("pgcrypto");
    expect(names).toContain("vector");
  });

  it("creates the HNSW cosine index on style_samples.embedding", async () => {
    const rows = await ctx.client<{ indexdef: string }[]>`
      select indexdef from pg_indexes where indexname = 'style_samples_embedding_hnsw'`;
    expect(rows[0]?.indexdef).toMatch(/USING hnsw .*vector_cosine_ops/);
  });

  it("inserts and selects one row per table", async () => {
    const { db, client } = ctx;
    const userId = await createAuthUser(client, "owner@test.local");

    const [ws] = await db.insert(s.workspaces).values({ name: "WS", slug: "ws" }).returning();
    ids.ws = ws.id;
    await db.insert(s.members).values({ workspace_id: ws.id, user_id: userId, role: "owner" });
    await db.insert(s.invites).values({
      workspace_id: ws.id, email: "w@test.local", role: "writer", token: "tok-1",
      expires_at: new Date(Date.now() + 86400e3),
    });
    const [pp] = await db.insert(s.platformProfiles).values({
      workspace_id: ws.id, name: "P", episode_seconds_min: 60, episode_seconds_max: 120,
      episode_count: 60, free_episodes: 10, paywall_episode: 11,
    }).returning();
    const [se] = await db.insert(s.series).values({
      workspace_id: ws.id, title: "Shaahi Waaris", language: "hinglish", script_system: "Latn",
      tropes: ["underdog_rise", "secret_identity"], register: { code_mix_pct: 40 },
      platform_profile_id: pp.id,
    }).returning();
    await db.insert(s.bibles).values({ series_id: se.id, sections: { premise: {} } });
    const [ch] = await db.insert(s.characters).values({
      series_id: se.id, name_native: "मीरा", name_roman: "Meera",
    }).returning();
    await db.insert(s.glossaryTerms).values({
      series_id: se.id, term_native: "हवेली", term_roman: "haveli", kind: "place",
    });
    const [ep] = await db.insert(s.episodes).values({ series_id: se.id, number: 1 }).returning();
    const [sv] = await db.insert(s.scriptVersions).values({
      episode_id: ep.id, version_no: 1, language: "hi", source: "ai", ai_share_pct: 100,
      content: { blocks: [{ id: "b1", type: "scene", text: "INT. HAVELI COURTYARD - NIGHT" }] },
    }).returning();
    await db.update(s.episodes).set({ current_version_id: sv.id }).where(eq(s.episodes.id, ep.id));
    await db.insert(s.comments).values({
      workspace_id: ws.id, episode_id: ep.id, version_id: sv.id, author_id: userId, body: "Nice hook",
    });
    await db.insert(s.evaluations).values({
      workspace_id: ws.id, target_type: "episode", target_id: ep.id, rubric_version: "v1",
      scores: {}, overall: "7.5", model: "test",
    });
    const [asset] = await db.insert(s.mediaAssets).values({
      workspace_id: ws.id, kind: "consent_doc", storage_key: "k", mime: "application/pdf", bytes: 10,
    }).returning();
    const [consent] = await db.insert(s.consentRecords).values({
      workspace_id: ws.id, type: "voice", subject_name: "Asha", signed_at: new Date(),
      document_asset_id: asset.id, created_by: userId,
    }).returning();
    await db.insert(s.styleSamples).values({
      workspace_id: ws.id, consent_record_id: consent.id, language: "hi", text: "नमूना",
      embedding: Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0)),
    });
    const [loc] = await db.insert(s.localizations).values({ series_id: se.id, target_language: "ta" }).returning();
    await db.insert(s.translatedLines).values({
      localization_id: loc.id, episode_id: ep.id, block_id: "b1", source_text: "नमस्ते", target_text: "வணக்கம்",
    });
    const [voice] = await db.insert(s.voices).values({
      provider: "sarvam", provider_voice_id: "v1", display_name: "Global voice", language: "hi",
    }).returning();
    await db.insert(s.voiceCastings).values({ series_id: se.id, character_id: ch.id, language: "hi", voice_id: voice.id });
    await db.insert(s.dubJobs).values({ workspace_id: ws.id, episode_id: ep.id, localization_id: loc.id });
    await db.insert(s.lipsyncJobs).values({ workspace_id: ws.id, episode_id: ep.id, localization_id: loc.id });
    await db.insert(s.complianceManifests).values({ asset_id: asset.id, consent_ids: [consent.id] });
    const received = new Date("2026-12-14T10:00:00Z");
    const [td] = await db.insert(s.takedownRequests).values({
      complainant_name: "X", complainant_email: "x@test.local", reason: "deepfake", received_at: received,
    }).returning();
    expect(td.sla_due_at.toISOString()).toBe("2026-12-14T12:00:00.000Z");
    await db.insert(s.llmCalls).values({
      workspace_id: ws.id, feature: "beats.score", provider: "openai", model: "m", status: "ok",
    });
    await db.insert(s.creditLedger).values({ workspace_id: ws.id, delta_ms: 60000, reason: "plan_grant", balance_after_ms: 60000 });
    await db.insert(s.subscriptions).values({ workspace_id: ws.id, plan_code: "studio", status: "active" });
    await db.insert(s.invoices).values({ workspace_id: ws.id, amount_paise: 1500000, gst_paise: 270000 });
    await db.insert(s.auditLog).values({ workspace_id: ws.id, actor_id: userId, action: "test" });
    await db.insert(s.jobProgress).values({ job_id: crypto.randomUUID(), progress: 50 });

    // One row in every table.
    const tables = [
      s.workspaces, s.members, s.invites, s.platformProfiles, s.series, s.bibles, s.characters,
      s.glossaryTerms, s.episodes, s.scriptVersions, s.comments, s.evaluations, s.consentRecords,
      s.styleSamples, s.localizations, s.translatedLines, s.voices, s.voiceCastings, s.mediaAssets,
      s.dubJobs, s.lipsyncJobs, s.complianceManifests, s.takedownRequests, s.llmCalls,
      s.creditLedger, s.subscriptions, s.invoices, s.auditLog, s.jobProgress,
    ];
    for (const t of tables) {
      const rows = await db.select().from(t);
      expect(rows.length).toBe(1);
    }
  });

  it("rejects a cloned voice without a consent record", async () => {
    await expect(
      ctx.db.insert(s.voices).values({
        provider: "elevenlabs", provider_voice_id: "clone", display_name: "Clone", language: "hi", is_cloned: true,
      }),
    ).rejects.toThrow();
    const err = await ctx.client`insert into voices (provider, provider_voice_id, display_name, language, is_cloned)
                                 values ('elevenlabs','c','C','hi', true)`.catch((e) => e);
    // The consent trigger (migration 0010) fires before the CHECK constraint.
    expect(String(err.message)).toMatch(/voices_cloned_requires_consent_ck|valid voice consent/);
  });

  it("allows a cloned voice that has a valid voice consent record", async () => {
    const [consent] = await ctx.db
      .insert(s.consentRecords)
      .values({ workspace_id: ids.ws, type: "voice", subject_name: "Asha", scope: { uses: ["clone_voice"] }, signed_at: new Date() })
      .returning();
    const [v] = await ctx.db.insert(s.voices).values({
      workspace_id: ids.ws, provider: "elevenlabs", provider_voice_id: "clone-ok", display_name: "Clone",
      language: "hi", is_cloned: true, consent_record_id: consent.id,
    }).returning();
    expect(v.is_cloned).toBe(true);
  });

  it("enforces unique (series_id, number) on episodes", async () => {
    const [ep] = await ctx.db.select().from(s.episodes).limit(1);
    await expect(ctx.db.insert(s.episodes).values({ series_id: ep.series_id, number: 1 })).rejects.toThrow();
  });

  it("seed is idempotent", async () => {
    const a = await seed(TEST_DB_URL, "seed@test.local");
    const b = await seed(TEST_DB_URL, "seed@test.local");
    expect(b.workspaceId).toBe(a.workspaceId);
    expect(b.ownerId).toBe(a.ownerId);
    expect(b.profiles).toBe(2);
    expect(b.owners).toBe(1);
  });
});
