/** Voice attributes, voice profiles, consent and casting inputs (client-safe). */
import { z } from "zod";

export const AGE_BANDS = ["child", "teen", "young_adult", "adult", "senior"] as const;
export const VOICE_GENDERS = ["female", "male", "neutral"] as const;
export const REGIONS = ["north", "south", "east", "west", "neutral"] as const;
export const TIMBRES = ["bright", "warm", "husky", "breathy", "deep"] as const;
const scale = z.number().int().min(1).max(5);

/** The 8 tagging axes. */
export const voiceAttributesSchema = z.object({
  age_band: z.enum(AGE_BANDS).optional(),
  gender: z.enum(VOICE_GENDERS).optional(),
  energy: scale.optional(),
  region: z.enum(REGIONS).optional(),
  pitch: scale.optional(),
  timbre: z.enum(TIMBRES).optional(),
  warmth: scale.optional(),
  pace: scale.optional(),
});
export type VoiceAttributes = z.infer<typeof voiceAttributesSchema>;

/** What a character should sound like ('loc.voice_profile' output). */
export const voiceProfileSchema = z.object({
  age_band: z.enum(AGE_BANDS),
  gender: z.enum(VOICE_GENDERS),
  energy: scale,
  pitch: scale,
  timbre: z.enum(TIMBRES),
  warmth: scale,
  pace: scale,
  region: z.enum(REGIONS),
});
export type VoiceProfile = z.infer<typeof voiceProfileSchema>;

export const CONSENT_USES = ["clone_voice", "tts_in_series", "promo"] as const;
export const consentInput = z.object({
  type: z.enum(["voice", "likeness", "writer_ip", "style_corpus"]),
  subject_name: z.string().trim().min(2).max(200),
  subject_contact: z.string().trim().max(200).optional().nullable(),
  scope: z.object({
    languages: z.array(z.string().min(2).max(10)).max(20).default([]),
    projects: z.union([z.literal("all"), z.array(z.uuid()).max(100)]).default("all"),
    uses: z.array(z.enum(CONSENT_USES)).max(3).default([]),
    territory: z.string().trim().max(100).default("India"),
  }),
  signed_at: z.coerce.date(),
  expires_at: z.coerce.date().optional().nullable(),
});
export type ConsentInput = z.infer<typeof consentInput>;

export const castInput = z.object({ character_id: z.uuid(), voice_id: z.uuid(), locked: z.boolean().default(false) });
export const previewInput = z.object({ character_id: z.uuid(), voice_id: z.uuid() });
export const voiceTagInput = z.object({ attributes: voiceAttributesSchema, active: z.boolean().optional() });
export const cloneMetaInput = z.object({
  name: z.string().trim().min(2).max(100),
  language: z.string().min(2).max(10),
  consent_record_id: z.uuid(),
  series_id: z.uuid().optional(),
  provider: z.enum(["sarvam", "elevenlabs"]).default("sarvam"),
});
