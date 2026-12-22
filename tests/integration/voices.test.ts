/** Voice library, casting, consent register and cloning against the test DB. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { createSeries } from "@/lib/server/series";
import { saveVersion } from "@/lib/server/scripts";
import { createGateway } from "@/lib/server/llm/gateway";
import { dbUsageStore } from "@/lib/server/llm/store";
import { parsePricing } from "@/lib/server/llm/pricing";
import { structuredVia } from "@/lib/server/llm/providers/base";
import { memoryStorage } from "@/lib/server/storage";
import { parseTtsPricing } from "@/lib/server/tts/pricing";
import { silenceWav } from "@/lib/server/tts/wav";
import type { TTSProvider } from "@/lib/server/tts/types";
import type { GenerateResult, LLMProvider, ProviderRequest } from "@/lib/server/llm/types";
import type { Actor } from "@/lib/server/editor";
import {
  castingData,
  chooseCasting,
  cloneVoice,
  consentAllowsClone,
  createConsent,
  ensureVoiceProfiles,
  generateSamples,
  isTagged,
  previewCasting,
  revokeConsent,
  syncVoices,
  tagVoice,
} from "@/lib/server/voices";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

const PROFILES: Record<string, object> = {
  Meera: { age_band: "young_adult", gender: "female", energy: 4, pitch: 4, timbre: "bright", warmth: 3, pace: 3, region: "north" },
  Kavya: { age_band: "young_adult", gender: "female", energy: 4, pitch: 4, timbre: "bright", warmth: 3, pace: 3, region: "north" },
  Arjun: { age_band: "young_adult", gender: "male", energy: 3, pitch: 2, timbre: "deep", warmth: 3, pace: 3, region: "north" },
  Dadi: { age_band: "senior", gender: "female", energy: 2, pitch: 3, timbre: "warm", warmth: 5, pace: 2, region: "north" },
  Raghav: { age_band: "adult", gender: "male", energy: 4, pitch: 2, timbre: "husky", warmth: 1, pace: 4, region: "north" },
  Munna: { age_band: "teen", gender: "male", energy: 5, pitch: 3, timbre: "bright", warmth: 4, pace: 4, region: "north" },
};

async function dbError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return String((e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message);
  }
  return "no error";
}

describe.skipIf(!hasTestDb)("voices, casting and consent", () => {
  let ctx: ReturnType<typeof testClient>;
  let wsId: string, userId: string, seriesId: string, otherSeriesId: string;
  let actor: Actor;
  const store = memoryStorage();
  const synthCalls: { voiceId: string; text: string }[] = [];
  const fakeTts: TTSProvider = {
    id: "sarvam",
    defaultModel: "bulbul:v3",
    languages: ["hi"],
    async listVoices(language) {
      if (language !== "hi") return [];
      return ["priya", "neha", "kavya", "roopa", "rahul", "amit", "rohan", "dev"].map((id) => ({ provider: "sarvam" as const, provider_voice_id: id, display_name: id, language }));
    },
    async synthesize(i) {
      synthCalls.push({ voiceId: i.voiceId, text: i.text });
      return { audio: silenceWav(1200), durationMs: 1200, chars: [...i.text].length, model: "bulbul:v3" };
    },
    async cloneVoice() {
      return { voiceId: "svc-abc", model: "voice-clone" };
    },
  };
  const tts = () => ({ providers: { sarvam: fakeTts }, database: ctx.db, pricing: parseTtsPricing({ models: [{ provider: "sarvam", model: "bulbul:v3", per_1k_inr: 3 }] }, 88), storage: store });

  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    const name = /"name":"(\w+)"/.exec(req.messages.at(-1)!.content)![1];
    return { text: JSON.stringify(PROFILES[name]), inputTokens: 5, outputTokens: 5, provider: "anthropic", model: req.model, latencyMs: 1 };
  }
  const provider: LLMProvider = { id: "anthropic", generate, generateStructured: (r, sc) => structuredVia(generate, r, sc) };
  const gw = () => createGateway({ providers: { anthropic: provider }, store: dbUsageStore(ctx.db), pricing: () => parsePricing({ models: [] }, 88) });

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    userId = await createAuthUser(ctx.client, "voice-owner@test.local");
    const [ws] = await ctx.db.insert(s.workspaces).values({ name: "Kissa Films", slug: "voice-ws" }).returning();
    wsId = ws.id;
    await ctx.db.insert(s.members).values({ workspace_id: wsId, user_id: userId, role: "owner" });
    actor = { workspaceId: wsId, userId, role: "owner" };
    seriesId = (await createSeries({ userId }, ws, { concept: "Haveli secrets and revenge", genre: "revenge", language: "hi" }, ctx.db)).id;
    otherSeriesId = (await createSeries({ userId }, ws, { concept: "A CEO romance in Mumbai", genre: "ceo_romance", language: "hi" }, ctx.db)).id;
    await ctx.db.insert(s.characters).values(Object.keys(PROFILES).map((n, i) => ({ series_id: seriesId, name_native: n, name_roman: n, sort: i })));
    const [ep] = await ctx.db.insert(s.episodes).values({ series_id: seriesId, number: 1, status: "approved" }).returning();
    await saveVersion(ctx.db, {
      episodeId: ep.id,
      content: { blocks: [{ id: "d1", type: "dialogue", character: "Meera", text: "राजगढ़ छोड़ दो, अभी।", est_ms: 2000 }], language: "hi", script: "Deva", est_total_ms: 60000 },
      authorId: null,
      source: "ai",
      aiSharePct: 100,
      metadata: {},
    });
  });
  afterAll(async () => ctx?.client.end());

  it("syncs vendor voices into the global library without duplicates and keeps tags", async () => {
    expect(await syncVoices({ sarvam: fakeTts }, ["hi", "ta"], ctx.db)).toEqual({ seen: 8, added: 8 });
    const [priya] = await ctx.db.select().from(s.voices).where(eq(s.voices.provider_voice_id, "priya"));
    await tagVoice(priya.id, { attributes: { gender: "female", age_band: "young_adult", energy: 4, pitch: 4, timbre: "bright", warmth: 3, pace: 3, region: "north" } }, ctx.db);
    expect(await syncVoices({ sarvam: fakeTts }, ["hi"], ctx.db)).toEqual({ seen: 8, added: 0 });
    const [again] = await ctx.db.select().from(s.voices).where(eq(s.voices.id, priya.id));
    expect(isTagged(again.attributes as never)).toBe(true);
  });

  it("generates samples for library voices", async () => {
    const r = await generateSamples({ language: "hi" }, tts());
    expect(r.generated).toBe(8);
    const rows = await ctx.db.select().from(s.voices);
    expect(rows.every((v) => v.sample_key && store.objects.has(v.sample_key))).toBe(true);
    const calls = await ctx.db.select().from(s.ttsCalls).where(eq(s.ttsCalls.purpose, "sample"));
    expect(calls).toHaveLength(8);
    expect(calls[0].cost_paise).toBeGreaterThan(0);
  });

  it("profiles characters and suggests different voices for the two leads", async () => {
    const tags: Record<string, object> = {
      neha: { gender: "female", age_band: "young_adult", energy: 3, pitch: 4, timbre: "bright", warmth: 4, pace: 3 },
      kavya: { gender: "female", age_band: "teen", energy: 4, pitch: 4, timbre: "bright" },
      roopa: { gender: "female", age_band: "senior", energy: 2, pitch: 3, timbre: "warm", warmth: 5, pace: 2 },
      rahul: { gender: "male", age_band: "young_adult", energy: 3, pitch: 2, timbre: "deep", warmth: 3, pace: 3 },
      amit: { gender: "male", age_band: "adult", energy: 4, pitch: 2, timbre: "husky", warmth: 1, pace: 4 },
      rohan: { gender: "male", age_band: "teen", energy: 5, pitch: 3, timbre: "bright" },
      dev: { gender: "male", age_band: "adult" },
    };
    for (const [id, attributes] of Object.entries(tags)) {
      const [v] = await ctx.db.select().from(s.voices).where(eq(s.voices.provider_voice_id, id));
      await tagVoice(v.id, { attributes }, ctx.db);
    }
    expect((await ensureVoiceProfiles({ workspaceId: wsId, userId, seriesId }, { gateway: gw(), database: ctx.db })).profiled).toBe(6);
    expect((await ensureVoiceProfiles({ workspaceId: wsId, userId, seriesId }, { gateway: gw(), database: ctx.db })).profiled).toBe(0);
    const d = await castingData(wsId, seriesId, "hi", ctx.db);
    const by = Object.fromEntries(d.characters.map((c) => [c.name, c]));
    expect(by.Meera.suggestions).toHaveLength(3);
    expect(by.Meera.pick).not.toBe(by.Kavya.pick);
    const names = (id: string | null) => d.voices.find((v) => v.id === id)?.display_name;
    expect(names(by.Meera.pick)).toBe("priya");
    expect(names(by.Dadi.pick)).toBe("roopa");
    expect(names(by.Arjun.pick)).toBe("rahul");
    // Hinglish casting draws on Hindi voices too
    expect((await castingData(wsId, seriesId, "hinglish", ctx.db)).voices).toHaveLength(8);
  });

  it("chooses and locks castings; main characters can't share a voice", async () => {
    const d = await castingData(wsId, seriesId, "hi", ctx.db);
    const meera = d.characters.find((c) => c.name === "Meera")!;
    const kavya = d.characters.find((c) => c.name === "Kavya")!;
    const munna = d.characters.find((c) => c.name === "Munna")!;
    await chooseCasting(actor, seriesId, "hi", { character_id: meera.id, voice_id: meera.pick, locked: true }, ctx.db);
    await expect(chooseCasting(actor, seriesId, "hi", { character_id: kavya.id, voice_id: meera.pick }, ctx.db)).rejects.toMatchObject({ code: "CONFLICT" });
    // minor characters may share
    await chooseCasting(actor, seriesId, "hi", { character_id: munna.id, voice_id: meera.pick }, ctx.db);
    await expect(chooseCasting(actor, seriesId, "hi", { character_id: meera.id, voice_id: kavya.pick }, ctx.db)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(chooseCasting({ ...actor, role: "writer" }, seriesId, "hi", { character_id: kavya.id, voice_id: kavya.pick }, ctx.db)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const after = await castingData(wsId, seriesId, "hi", ctx.db);
    expect(after.characters.find((c) => c.name === "Kavya")!.suggestions.map((v) => v.id)).not.toContain(meera.pick);
  });

  it("previews the character's first real line", async () => {
    const d = await castingData(wsId, seriesId, "hi", ctx.db);
    const meera = d.characters.find((c) => c.name === "Meera")!;
    const out = await previewCasting(actor, seriesId, "hi", { character_id: meera.id, voice_id: meera.pick }, tts());
    expect(out.text).toBe("राजगढ़ छोड़ दो, अभी।");
    expect(out.url).toContain("previews");
  });

  let consentId: string;
  it("records consent with its document and checks clone scope", async () => {
    await expect(createConsent({ ...actor, role: "head_writer" }, {}, null, { database: ctx.db, storage: store })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      createConsent(actor, { type: "voice", subject_name: "Asha", scope: { uses: ["clone_voice"] }, signed_at: "2026-12-01" }, { body: Buffer.from("x"), mime: "text/html", filename: "x.html" }, { database: ctx.db, storage: store }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const c = await createConsent(
      actor,
      { type: "voice", subject_name: "Asha Rao", scope: { languages: ["hi"], projects: [seriesId], uses: ["clone_voice", "tts_in_series"] }, signed_at: "2026-12-01" },
      { body: Buffer.from("%PDF-1.7"), mime: "application/pdf", filename: "asha consent.pdf" },
      { database: ctx.db, storage: store },
    );
    consentId = c.id;
    expect(c.document_asset_id).toBeTruthy();
    expect(consentAllowsClone(c, "hi", seriesId)).toBeNull();
    expect(consentAllowsClone(c, "ta", seriesId)).toMatch(/does not cover/);
    expect(consentAllowsClone(c, "hi", otherSeriesId)).toMatch(/series/);
  });

  it("DB blocks cloned voices without a valid consent", async () => {
    const base = { workspace_id: wsId, provider: "sarvam" as const, provider_voice_id: "svc-x", display_name: "X", language: "hi", is_cloned: true };
    await expect(ctx.db.insert(s.voices).values(base)).rejects.toThrow();
    const [likeness] = await ctx.db.insert(s.consentRecords).values({ workspace_id: wsId, type: "likeness", subject_name: "L", scope: { uses: ["clone_voice"] }, signed_at: new Date() }).returning();
    expect(await dbError(ctx.db.insert(s.voices).values({ ...base, consent_record_id: likeness.id }))).toMatch(/valid voice consent/);
    expect(await dbError(ctx.db.insert(s.voices).values({ ...base, consent_record_id: consentId, language: "ta" }))).toMatch(/valid voice consent/);
    const [ok] = await ctx.db.insert(s.voices).values({ ...base, consent_record_id: consentId }).returning();
    expect(ok.is_cloned).toBe(true);
    await ctx.db.delete(s.voices).where(eq(s.voices.id, ok.id));
  });

  it("clones only with the flag and a valid consent", async () => {
    const audio = { body: silenceWav(100), mime: "audio/wav", filename: "ref.wav" };
    const meta = { name: "Asha", language: "hi", consent_record_id: consentId, series_id: seriesId };
    await expect(cloneVoice(actor, meta, audio, tts())).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/not enabled/) });
    await ctx.db.update(s.workspaces).set({ settings: { flags: { voice_cloning: true } } }).where(eq(s.workspaces.id, wsId));
    await expect(cloneVoice(actor, { ...meta, series_id: otherSeriesId }, audio, tts())).rejects.toMatchObject({ code: "FORBIDDEN" });
    const v = await cloneVoice(actor, meta, audio, tts());
    expect(v).toMatchObject({ is_cloned: true, consent_record_id: consentId, provider_voice_id: "svc-abc", active: true });
  });

  it("revoking consent disables the voice, flags assets, unlocks castings and notifies admins", async () => {
    const [cloned] = await ctx.db.select().from(s.voices).where(eq(s.voices.consent_record_id, consentId));
    const d = await castingData(wsId, seriesId, "hi", ctx.db);
    const dadi = d.characters.find((c) => c.name === "Dadi")!;
    await chooseCasting(actor, seriesId, "hi", { character_id: dadi.id, voice_id: cloned.id, locked: true }, ctx.db);
    const [dub] = await ctx.db
      .insert(s.mediaAssets)
      .values({ workspace_id: wsId, kind: "mix", storage_key: "k/mix.wav", mime: "audio/wav", bytes: 1, metadata: { voice_ids: [cloned.id] } })
      .returning();
    const [other] = await ctx.db.insert(s.mediaAssets).values({ workspace_id: wsId, kind: "mix", storage_key: "k/other.wav", mime: "audio/wav", bytes: 1, metadata: { voice_ids: ["nope"] } }).returning();
    const out = await revokeConsent(actor, consentId, ctx.db);
    expect(out).toMatchObject({ type: "voice", voices_disabled: 1, assets_flagged: 1 });
    const [v] = await ctx.db.select().from(s.voices).where(eq(s.voices.id, cloned.id));
    expect(v.active).toBe(false);
    const [a] = await ctx.db.select().from(s.mediaAssets).where(eq(s.mediaAssets.id, dub.id));
    expect(a.metadata).toMatchObject({ flagged_consent_revoked: true, voice_ids: [cloned.id] });
    const [b] = await ctx.db.select().from(s.mediaAssets).where(eq(s.mediaAssets.id, other.id));
    expect(b.metadata).not.toHaveProperty("flagged_consent_revoked");
    const [cast] = await ctx.db.select().from(s.voiceCastings).where(and(eq(s.voiceCastings.character_id, dadi.id), eq(s.voiceCastings.language, "hi")));
    expect(cast.locked).toBe(false);
    const notes = await ctx.db.select().from(s.notifications).where(eq(s.notifications.kind, "consent_revoked"));
    expect(notes).toHaveLength(1);
    const audits = await ctx.db.select().from(s.auditLog).where(eq(s.auditLog.action, "consent.revoked"));
    expect(audits).toHaveLength(1);
    // the DB refuses to re-activate it
    expect(await dbError(ctx.db.update(s.voices).set({ active: true }).where(eq(s.voices.id, cloned.id)))).toMatch(/valid voice consent/);
    await expect(revokeConsent(actor, consentId, ctx.db)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // disabled voices drop out of casting
    expect((await castingData(wsId, seriesId, "hi", ctx.db)).voices.map((x) => x.id)).not.toContain(cloned.id);
  });
});
