import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { characters as charactersTable, consentRecords, episodes, localizations, mediaAssets, members, notifications, scriptVersions, series as seriesTable, translatedLines, voiceCastings, voices, workspaces } from "@/db/schema";
import { can } from "@/lib/authz";
import { hasFlag } from "@/lib/flags";
import { castSeries, MAIN_CHARACTER_COUNT, type CastVoice } from "@/lib/loc/casting";
import { SAMPLE_LINES } from "@/lib/loc/sample-lines";
import type { Block } from "@/lib/schemas/script";
import { castInput, cloneMetaInput, consentInput, previewInput, voiceAttributesSchema, voiceProfileSchema, voiceTagInput, type VoiceAttributes, type VoiceProfile } from "@/lib/schemas/voice";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import { nfc } from "@/lib/text";
import { audit } from "./audit";
import { db as defaultDb, type DB } from "./db";
import type { Actor } from "./editor";
import { AppError } from "./errors";
import type { Gateway } from "./llm/gateway";
import { prompts } from "./llm/promptRegistry";
import { getSeries } from "./series";
import { assetKey, storage as defaultStorage, type ObjectStorage } from "./storage";
import { revokeStyleConsent } from "./style";
import { cloneLogged, synthesizeLogged, type TtsDeps, type TtsProviderId, type TtsRegistry } from "./tts";

const UUID = /^[0-9a-f-]{36}$/i;
const ttsLanguage = (lang: string) => (lang === "hinglish" ? "hi" : lang);

// ---------------------------------------------------------------------------
// Library sync + tagging (platform admin)
// ---------------------------------------------------------------------------

function hintAttributes(hints: Record<string, string> | undefined): VoiceAttributes {
  const out: VoiceAttributes = {};
  const g = hints?.gender?.toLowerCase();
  if (g === "female" || g === "male" || g === "neutral") out.gender = g;
  const age = hints?.age?.toLowerCase();
  if (age === "young") out.age_band = "young_adult";
  else if (age === "middle aged" || age === "middle_aged") out.age_band = "adult";
  else if (age === "old") out.age_band = "senior";
  return out;
}

/** Pull vendor voice lists into the global library (workspace_id null). Existing tags are kept. */
export async function syncVoices(providers: TtsRegistry, languages: string[], database: DB = defaultDb()) {
  let added = 0;
  let seen = 0;
  for (const p of Object.values(providers)) {
    if (!p) continue;
    for (const language of languages) {
      const list = await p.listVoices(language);
      seen += list.length;
      for (const v of list) {
        const rows = await database
          .insert(voices)
          .values({ workspace_id: null, provider: v.provider, provider_voice_id: v.provider_voice_id, display_name: v.display_name, language, attributes: hintAttributes(v.hints) })
          .onConflictDoNothing({ target: [voices.provider, voices.provider_voice_id, voices.language], where: sql`workspace_id IS NULL` })
          .returning({ id: voices.id });
        added += rows.length;
      }
    }
  }
  return { seen, added };
}

export async function listLibrary(language: string | null, database: DB = defaultDb()) {
  return database
    .select()
    .from(voices)
    .where(and(isNull(voices.workspace_id), language ? eq(voices.language, language) : sql`true`))
    .orderBy(asc(voices.language), asc(voices.display_name));
}

export async function tagVoice(voiceId: string, raw: unknown, database: DB = defaultDb()) {
  const input = voiceTagInput.parse(raw);
  if (!UUID.test(voiceId)) throw new AppError("NOT_FOUND", "Voice not found");
  const [row] = await database
    .update(voices)
    .set({ attributes: input.attributes, ...(input.active === undefined ? {} : { active: input.active }) })
    .where(and(eq(voices.id, voiceId), isNull(voices.workspace_id)))
    .returning();
  if (!row) throw new AppError("NOT_FOUND", "Voice not found");
  return row;
}

/** A voice "counts" for the launch target when it has gender, age band and at least 3 more axes tagged. */
export function isTagged(attrs: VoiceAttributes) {
  const keys = Object.keys(voiceAttributesSchema.parse(attrs ?? {}));
  return keys.includes("gender") && keys.includes("age_band") && keys.length >= 5;
}

/** Job 'voice.sample': synthesize the standard line for library voices without a sample. */
export async function generateSamples(data: { voiceIds?: string[]; language?: string }, deps: TtsDeps & { storage?: ObjectStorage; onProgress?: (p: number) => unknown }) {
  const database = deps.database ?? defaultDb();
  const store = deps.storage ?? defaultStorage();
  const rows = await database
    .select()
    .from(voices)
    .where(
      and(
        isNull(voices.workspace_id),
        data.voiceIds?.length ? inArray(voices.id, data.voiceIds) : isNull(voices.sample_key),
        data.language ? eq(voices.language, data.language) : sql`true`,
      ),
    );
  let done = 0;
  for (const v of rows) {
    const line = SAMPLE_LINES[v.language];
    if (!line) continue;
    const r = await synthesizeLogged(deps, v.provider as TtsProviderId, { voiceId: v.provider_voice_id, text: line, language: v.language }, { workspaceId: null, purpose: "sample" });
    const key = `global/voice_samples/${v.id}.wav`;
    await store.put(key, r.audio, "audio/wav");
    await database.update(voices).set({ sample_key: key }).where(eq(voices.id, v.id));
    done++;
    await deps.onProgress?.((done / rows.length) * 100);
  }
  return { generated: done };
}

// ---------------------------------------------------------------------------
// Consent register
// ---------------------------------------------------------------------------

export const CONSENT_DOC_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;
export const CONSENT_DOC_MAX_BYTES = 10 * 1024 * 1024;

export async function listConsents(workspaceId: string, database: DB = defaultDb()) {
  return database
    .select({
      record: consentRecords,
      voices: sql<number>`(select count(*) from voices v where v.consent_record_id = "consent_records"."id")`.mapWith(Number),
    })
    .from(consentRecords)
    .where(eq(consentRecords.workspace_id, workspaceId))
    .orderBy(sql`${consentRecords.created_at} desc`);
}

export async function createConsent(
  actor: Actor,
  raw: unknown,
  doc: { body: Buffer; mime: string; filename: string } | null,
  deps: { database?: DB; storage?: ObjectStorage } = {},
) {
  if (!can({ role: actor.role }, "manage_consent")) throw new AppError("FORBIDDEN", "Only owners and admins manage consent records");
  const input = consentInput.parse(raw);
  if (input.expires_at && input.expires_at <= input.signed_at) throw new AppError("BAD_REQUEST", "Expiry must be after the signing date");
  if (doc) {
    if (!(CONSENT_DOC_TYPES as readonly string[]).includes(doc.mime)) throw new AppError("BAD_REQUEST", "Upload a PDF or an image of the signed form");
    if (doc.body.length > CONSENT_DOC_MAX_BYTES) throw new AppError("BAD_REQUEST", "The document is over 10 MB");
  }
  const database = deps.database ?? defaultDb();
  if (input.scope.projects !== "all" && input.scope.projects.length) {
    const owned = await database.select({ id: seriesTable.id }).from(seriesTable).where(and(eq(seriesTable.workspace_id, actor.workspaceId), inArray(seriesTable.id, input.scope.projects)));
    if (owned.length !== input.scope.projects.length) throw new AppError("BAD_REQUEST", "Unknown series in scope");
  }
  let assetId: string | null = null;
  if (doc) {
    assetId = randomUUID();
    const key = assetKey(actor.workspaceId, "consent", assetId, doc.filename.replace(/[^\w.-]+/g, "_").slice(0, 80) || "consent");
    await (deps.storage ?? defaultStorage()).put(key, doc.body, doc.mime);
    await database.insert(mediaAssets).values({
      id: assetId,
      workspace_id: actor.workspaceId,
      kind: "consent_doc",
      storage_key: key,
      mime: doc.mime,
      bytes: doc.body.length,
      checksum_sha256: createHash("sha256").update(doc.body).digest("hex"),
      metadata: { filename: doc.filename },
    });
  }
  return database.transaction(async (tx) => {
    const [row] = await tx
      .insert(consentRecords)
      .values({
        workspace_id: actor.workspaceId,
        type: input.type,
        subject_name: nfc(input.subject_name),
        subject_contact: input.subject_contact ?? null,
        scope: { ...input.scope, territory: nfc(input.scope.territory) },
        document_asset_id: assetId,
        signed_at: input.signed_at,
        expires_at: input.expires_at ?? null,
        created_by: actor.userId,
      })
      .returning();
    await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "consent.created", target: { type: "consent_record", id: row.id }, payload: { type: input.type, uses: input.scope.uses } }, tx);
    return row;
  });
}

/**
 * Revoke: sets revoked_at, deactivates cloned voices on it, flags media that used them
 * (metadata.voice_ids or their samples), audits and notifies owners/admins.
 */
export async function revokeConsent(actor: Actor, consentId: string, database: DB = defaultDb()) {
  if (!can({ role: actor.role }, "manage_consent")) throw new AppError("FORBIDDEN", "Only owners and admins manage consent records");
  if (!UUID.test(consentId)) throw new AppError("NOT_FOUND", "Consent record not found");
  const [existing] = await database.select().from(consentRecords).where(and(eq(consentRecords.id, consentId), eq(consentRecords.workspace_id, actor.workspaceId)));
  if (!existing || existing.revoked_at) throw new AppError("NOT_FOUND", "Consent record not found or already revoked");
  if (existing.type === "style_corpus") {
    await revokeStyleConsent(actor, actor.workspaceId, consentId, database);
    return { type: existing.type, voices_disabled: 0, assets_flagged: 0 };
  }
  return database.transaction(async (tx) => {
    await tx.update(consentRecords).set({ revoked_at: new Date() }).where(eq(consentRecords.id, consentId));
    const disabled = await tx.update(voices).set({ active: false }).where(eq(voices.consent_record_id, consentId)).returning({ id: voices.id, sample_asset_id: voices.sample_asset_id });
    const ids = disabled.map((v) => v.id);
    const sampleIds = disabled.map((v) => v.sample_asset_id).filter((x): x is string => !!x);
    let flagged = 0;
    if (ids.length) {
      const idArray = sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::text[]`;
      const rows = await tx
        .update(mediaAssets)
        .set({ metadata: sql`${mediaAssets.metadata} || '{"flagged_consent_revoked": true}'::jsonb` })
        .where(
          and(
            eq(mediaAssets.workspace_id, actor.workspaceId),
            or(sql`coalesce(${mediaAssets.metadata}->'voice_ids', '[]'::jsonb) ?| ${idArray}`, sampleIds.length ? inArray(mediaAssets.id, sampleIds) : sql`false`),
          ),
        )
        .returning({ id: mediaAssets.id });
      flagged = rows.length;
    }
    // Castings on disabled voices are unlocked so the next dub can't use them.
    if (ids.length) await tx.update(voiceCastings).set({ locked: false }).where(inArray(voiceCastings.voice_id, ids));
    await audit(
      { workspaceId: actor.workspaceId, actorId: actor.userId, action: "consent.revoked", target: { type: "consent_record", id: consentId }, payload: { type: existing.type, voices_disabled: ids.length, assets_flagged: flagged } },
      tx,
    );
    const admins = await tx.select({ user_id: members.user_id }).from(members).where(and(eq(members.workspace_id, actor.workspaceId), inArray(members.role, ["owner", "admin"])));
    if (admins.length)
      await tx.insert(notifications).values(
        admins.map((a) => ({ workspace_id: actor.workspaceId, user_id: a.user_id, kind: "consent_revoked", payload: { consent_id: consentId, subject: existing.subject_name, voices_disabled: ids.length, assets_flagged: flagged } })),
      );
    return { type: existing.type, voices_disabled: ids.length, assets_flagged: flagged };
  });
}

/** Is this consent valid for cloning a voice in `language` for `seriesId`? Mirrors the DB trigger, plus project scope. */
export function consentAllowsClone(c: typeof consentRecords.$inferSelect, language: string, seriesId?: string, now = new Date()): string | null {
  const scope = (c.scope ?? {}) as { languages?: string[]; projects?: "all" | string[]; uses?: string[] };
  if (c.type !== "voice") return "The consent record is not a voice consent";
  if (c.revoked_at) return "The consent was revoked";
  if (c.expires_at && c.expires_at <= now) return "The consent has expired";
  if (!scope.uses?.includes("clone_voice")) return "The consent does not cover voice cloning";
  if (scope.languages?.length && !scope.languages.includes(language)) return `The consent does not cover ${LANGUAGE_LABELS[language] ?? language}`;
  if (scope.projects && scope.projects !== "all" && (!seriesId || !scope.projects.includes(seriesId))) return "The consent does not cover this series";
  return null;
}

/** Instant voice clone (flag 'voice_cloning'), gated on a valid voice consent. */
export async function cloneVoice(
  actor: Actor,
  raw: unknown,
  audio: { body: Buffer; mime: string; filename: string },
  deps: TtsDeps & { storage?: ObjectStorage },
) {
  const database = deps.database ?? defaultDb();
  if (!can({ role: actor.role }, "manage_consent") && !can({ role: actor.role }, "localize")) throw new AppError("FORBIDDEN", "You can't clone voices");
  const [ws] = await database.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, actor.workspaceId));
  if (!hasFlag(ws?.settings, "voice_cloning")) throw new AppError("FORBIDDEN", "Voice cloning is not enabled for this workspace");
  const meta = cloneMetaInput.parse(raw);
  if (!audio.mime.startsWith("audio/")) throw new AppError("BAD_REQUEST", "Upload an audio file (WAV recommended)");
  if (audio.body.length > 10 * 1024 * 1024) throw new AppError("BAD_REQUEST", "Reference audio must be under 10 MB");
  const [c] = await database.select().from(consentRecords).where(and(eq(consentRecords.id, meta.consent_record_id), eq(consentRecords.workspace_id, actor.workspaceId)));
  if (!c) throw new AppError("NOT_FOUND", "Consent record not found");
  const problem = consentAllowsClone(c, meta.language, meta.series_id);
  if (problem) throw new AppError("FORBIDDEN", problem);
  const { voiceId } = await cloneLogged(deps, meta.provider, { name: meta.name, language: ttsLanguage(meta.language), audio: audio.body, filename: audio.filename, mime: audio.mime }, actor);
  return database.transaction(async (tx) => {
    const [v] = await tx
      .insert(voices)
      .values({ workspace_id: actor.workspaceId, provider: meta.provider, provider_voice_id: voiceId, display_name: `${nfc(meta.name)} (cloned)`, language: meta.language, is_cloned: true, consent_record_id: c.id, attributes: {} })
      .returning();
    await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: "voice.cloned", target: { type: "voice", id: v.id }, payload: { consent_record_id: c.id, provider: meta.provider, language: meta.language } }, tx);
    return v;
  });
}

// ---------------------------------------------------------------------------
// Casting
// ---------------------------------------------------------------------------

type GW = Pick<Gateway, "generateStructured">;

/** Job 'voice.profiles': one cheap LLM call per character that has no voice profile yet. */
export async function ensureVoiceProfiles(data: { workspaceId: string; userId: string; seriesId: string }, deps: { gateway: GW; database?: DB; onProgress?: (p: number) => unknown }) {
  const database = deps.database ?? defaultDb();
  const s = await getSeries(data.workspaceId, data.seriesId, database);
  const chars = await database.select().from(charactersTable).where(and(eq(charactersTable.series_id, s.id), isNull(charactersTable.voice_profile))).orderBy(asc(charactersTable.sort));
  let n = 0;
  for (const c of chars) {
    const p = prompts().render("loc.voice_profile", {
      language: LANGUAGE_LABELS[s.language] ?? s.language,
      setting: (s.register as { setting?: string })?.setting ?? "metro",
      character_json: JSON.stringify({ name: c.name_roman, age: c.age, gender: c.gender, archetype: c.archetype, speech_style: c.speech_style, want: c.want }),
    });
    const { data: profile } = await deps.gateway.generateStructured(
      { feature: "loc.voice_profile", system: p.system, messages: [{ role: "user", content: p.user }], maxTokens: 300, jsonMode: true, workspaceId: data.workspaceId, userId: data.userId, promptId: p.id, promptVersion: p.version },
      voiceProfileSchema,
    );
    await database.update(charactersTable).set({ voice_profile: profile }).where(eq(charactersTable.id, c.id));
    n++;
    await deps.onProgress?.((n / chars.length) * 100);
  }
  return { profiled: n };
}

async function availableVoices(database: DB, workspaceId: string, language: string) {
  const langs = language === "hinglish" ? ["hinglish", "hi"] : [language];
  return database
    .select()
    .from(voices)
    .where(and(eq(voices.active, true), inArray(voices.language, langs), or(isNull(voices.workspace_id), eq(voices.workspace_id, workspaceId))))
    .orderBy(asc(voices.display_name));
}

export async function castingData(workspaceId: string, seriesId: string, language: string, database: DB = defaultDb()) {
  const s = await getSeries(workspaceId, seriesId, database);
  const chars = await database.select().from(charactersTable).where(eq(charactersTable.series_id, s.id)).orderBy(asc(charactersTable.sort), asc(charactersTable.created_at));
  const castings = await database.select().from(voiceCastings).where(and(eq(voiceCastings.series_id, s.id), eq(voiceCastings.language, language)));
  const pool = await availableVoices(database, workspaceId, language);
  const castVoices: CastVoice[] = pool.map((v) => ({ id: v.id, display_name: v.display_name, attributes: (v.attributes ?? {}) as VoiceAttributes }));
  const profiled = chars.filter((c) => c.voice_profile);
  const plan = castSeries(
    profiled.map((c) => {
      const cast = castings.find((x) => x.character_id === c.id);
      return { id: c.id, profile: c.voice_profile as VoiceProfile, main: chars.indexOf(c) < MAIN_CHARACTER_COUNT, current: cast?.voice_id ?? null, locked: cast?.locked };
    }),
    castVoices,
  );
  return {
    series: s,
    voices: pool.map((v) => ({ id: v.id, display_name: v.display_name, provider: v.provider, attributes: v.attributes as VoiceAttributes, is_cloned: v.is_cloned, has_sample: !!(v.sample_key || v.sample_asset_id) })),
    characters: chars.map((c, i) => {
      const cast = castings.find((x) => x.character_id === c.id);
      const p = plan.get(c.id);
      return { id: c.id, name: c.name_roman, name_native: c.name_native, main: i < MAIN_CHARACTER_COUNT, profile: c.voice_profile as VoiceProfile | null, casting: cast ? { voice_id: cast.voice_id, locked: cast.locked } : null, suggestions: p?.suggestions ?? [], pick: p?.pick ?? null };
    }),
  };
}

export async function chooseCasting(actor: Actor, seriesId: string, language: string, raw: unknown, database: DB = defaultDb()) {
  if (!can({ role: actor.role }, "localize")) throw new AppError("FORBIDDEN", "You can't cast voices");
  const input = castInput.parse(raw);
  const s = await getSeries(actor.workspaceId, seriesId, database);
  const chars = await database.select({ id: charactersTable.id }).from(charactersTable).where(eq(charactersTable.series_id, s.id)).orderBy(asc(charactersTable.sort), asc(charactersTable.created_at));
  const idx = chars.findIndex((c) => c.id === input.character_id);
  if (idx < 0) throw new AppError("NOT_FOUND", "Character not found");
  const pool = await availableVoices(database, actor.workspaceId, language);
  if (!pool.some((v) => v.id === input.voice_id)) throw new AppError("BAD_REQUEST", "That voice isn't available for this language");
  const existing = await database.select().from(voiceCastings).where(and(eq(voiceCastings.series_id, s.id), eq(voiceCastings.language, language)));
  const mine = existing.find((c) => c.character_id === input.character_id);
  if (mine?.locked && mine.voice_id !== input.voice_id) throw new AppError("CONFLICT", "This casting is locked. Unlock it first.");
  if (idx < MAIN_CHARACTER_COUNT) {
    const mainIds = new Set(chars.slice(0, MAIN_CHARACTER_COUNT).map((c) => c.id));
    if (existing.some((c) => c.character_id !== input.character_id && mainIds.has(c.character_id) && c.voice_id === input.voice_id))
      throw new AppError("CONFLICT", "Another main character already has this voice");
  }
  const [row] = await database
    .insert(voiceCastings)
    .values({ series_id: s.id, character_id: input.character_id, language, voice_id: input.voice_id, locked: input.locked })
    .onConflictDoUpdate({ target: [voiceCastings.series_id, voiceCastings.character_id, voiceCastings.language], set: { voice_id: input.voice_id, locked: input.locked, updated_at: new Date() } })
    .returning();
  await database.update(localizations).set({ status: "casting" }).where(and(eq(localizations.series_id, s.id), eq(localizations.target_language, language), eq(localizations.status, "reviewing")));
  await audit({ workspaceId: actor.workspaceId, actorId: actor.userId, action: input.locked ? "casting.locked" : "casting.chosen", target: { type: "voice_casting", id: row.id }, payload: { language, voice_id: input.voice_id } }, database);
  return row;
}

/** The character's first real line in this language: translated, else source when it's the series language, else the sample line. */
async function firstLine(database: DB, seriesId: string, seriesLanguage: string, characterId: string, names: string[], language: string): Promise<string> {
  const eps = await database
    .select({ id: episodes.id, content: scriptVersions.content })
    .from(episodes)
    .innerJoin(scriptVersions, eq(scriptVersions.id, episodes.current_version_id))
    .where(eq(episodes.series_id, seriesId))
    .orderBy(asc(episodes.number))
    .limit(5);
  for (const ep of eps) {
    const blocks = ((ep.content as { blocks?: Block[] })?.blocks ?? []).filter(
      (b): b is Extract<Block, { type: "dialogue" }> => b.type === "dialogue" && (b.character_id === characterId || names.includes(b.character)),
    );
    if (!blocks.length) continue;
    if (language === seriesLanguage) return blocks[0].text;
    const [t] = await database
      .select({ text: translatedLines.target_text })
      .from(translatedLines)
      .innerJoin(localizations, eq(localizations.id, translatedLines.localization_id))
      .where(and(eq(localizations.series_id, seriesId), eq(localizations.target_language, language), eq(translatedLines.episode_id, ep.id), inArray(translatedLines.block_id, blocks.map((b) => b.id)), sql`${translatedLines.target_text} is not null`))
      .limit(1);
    if (t?.text) return t.text;
  }
  return SAMPLE_LINES[language] ?? SAMPLE_LINES.hi;
}

/** Synthesize a preview of a voice reading the character's first line; returns a 10-minute URL. */
export async function previewCasting(actor: Actor, seriesId: string, language: string, raw: unknown, deps: TtsDeps & { storage?: ObjectStorage }) {
  const database = deps.database ?? defaultDb();
  const input = previewInput.parse(raw);
  const s = await getSeries(actor.workspaceId, seriesId, database);
  const [c] = await database.select().from(charactersTable).where(and(eq(charactersTable.id, input.character_id), eq(charactersTable.series_id, s.id)));
  if (!c) throw new AppError("NOT_FOUND", "Character not found");
  const [v] = (await availableVoices(database, actor.workspaceId, language)).filter((x) => x.id === input.voice_id);
  if (!v) throw new AppError("NOT_FOUND", "Voice not found");
  const text = await firstLine(database, s.id, s.language, c.id, [c.name_roman, c.name_native], language);
  const r = await synthesizeLogged(deps, v.provider as TtsProviderId, { voiceId: v.provider_voice_id, text: text.slice(0, 500), language: ttsLanguage(language) }, { workspaceId: actor.workspaceId, userId: actor.userId, purpose: "preview" });
  const store = deps.storage ?? defaultStorage();
  const key = `${actor.workspaceId}/previews/${s.id}/${c.id}-${v.id}.wav`;
  await store.put(key, r.audio, "audio/wav");
  return { url: await store.presignGet(key, 600), text, duration_ms: r.durationMs };
}

/** Signed URL for a voice's sample (library key or workspace asset). */
export async function voiceSampleUrl(workspaceId: string, voiceId: string, deps: { database?: DB; storage?: ObjectStorage } = {}) {
  const database = deps.database ?? defaultDb();
  if (!UUID.test(voiceId)) throw new AppError("NOT_FOUND", "Voice not found");
  const [v] = await database.select().from(voices).where(and(eq(voices.id, voiceId), or(isNull(voices.workspace_id), eq(voices.workspace_id, workspaceId))));
  if (!v) throw new AppError("NOT_FOUND", "Voice not found");
  let key = v.sample_key;
  if (!key && v.sample_asset_id) {
    const [a] = await database.select({ key: mediaAssets.storage_key }).from(mediaAssets).where(and(eq(mediaAssets.id, v.sample_asset_id), eq(mediaAssets.workspace_id, workspaceId)));
    key = a?.key ?? null;
  }
  if (!key) throw new AppError("NOT_FOUND", "This voice has no sample yet");
  return (deps.storage ?? defaultStorage()).presignGet(key, 600);
}

export async function listWorkspaceVoices(workspaceId: string, database: DB = defaultDb()) {
  return database.select().from(voices).where(eq(voices.workspace_id, workspaceId)).orderBy(asc(voices.created_at));
}
