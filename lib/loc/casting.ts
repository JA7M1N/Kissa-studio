/**
 * Auto-casting (client-safe, pure, deterministic). Each voice is scored against the
 * character's target profile on the 8 tagging axes; untagged axes get partial credit so
 * tagged voices rank first. A gender mismatch rules a voice out.
 */
import { AGE_BANDS, type VoiceAttributes, type VoiceProfile } from "../schemas/voice";

export const CAST_WEIGHTS = { gender: 3, age_band: 2, energy: 1, pitch: 1, timbre: 1, warmth: 1, pace: 0.5, region: 0.5 } as const;
const UNTAGGED = 0.3;

export interface CastVoice {
  id: string;
  display_name: string;
  attributes: VoiceAttributes;
}

export interface ScoredVoice extends CastVoice {
  score: number;
}

const numeric = (a: number | undefined, b: number) => (a === undefined ? UNTAGGED : 1 - Math.abs(a - b) / 4);

/** Match score 0..1, or -1 when the voice can't play the character. */
export function scoreVoice(profile: VoiceProfile, attrs: VoiceAttributes): number {
  if (attrs.gender && profile.gender !== "neutral" && attrs.gender !== "neutral" && attrs.gender !== profile.gender) return -1;
  let total = 0;
  let max = 0;
  const add = (w: number, v: number) => {
    total += w * v;
    max += w;
  };
  add(CAST_WEIGHTS.gender, attrs.gender === undefined ? UNTAGGED : attrs.gender === profile.gender ? 1 : 0.5);
  if (attrs.age_band === undefined) add(CAST_WEIGHTS.age_band, UNTAGGED);
  else {
    const d = Math.abs(AGE_BANDS.indexOf(attrs.age_band) - AGE_BANDS.indexOf(profile.age_band));
    add(CAST_WEIGHTS.age_band, d === 0 ? 1 : d === 1 ? 0.5 : 0);
  }
  add(CAST_WEIGHTS.energy, numeric(attrs.energy, profile.energy));
  add(CAST_WEIGHTS.pitch, numeric(attrs.pitch, profile.pitch));
  add(CAST_WEIGHTS.timbre, attrs.timbre === undefined ? UNTAGGED : attrs.timbre === profile.timbre ? 1 : 0);
  add(CAST_WEIGHTS.warmth, numeric(attrs.warmth, profile.warmth));
  add(CAST_WEIGHTS.pace, numeric(attrs.pace, profile.pace));
  add(CAST_WEIGHTS.region, attrs.region === undefined ? UNTAGGED : attrs.region === profile.region || attrs.region === "neutral" || profile.region === "neutral" ? 1 : 0);
  return Math.round((total / max) * 1000) / 1000;
}

/** Top-k voices for one character, excluding `exclude` (voices held by other main characters). */
export function suggestVoices(profile: VoiceProfile, voices: CastVoice[], k = 3, exclude: Set<string> = new Set()): ScoredVoice[] {
  return voices
    .filter((v) => !exclude.has(v.id))
    .map((v) => ({ ...v, score: scoreVoice(profile, v.attributes) }))
    .filter((v) => v.score >= 0)
    .sort((a, b) => b.score - a.score || a.display_name.localeCompare(b.display_name) || a.id.localeCompare(b.id))
    .slice(0, k);
}

export interface CastCharacter {
  id: string;
  profile: VoiceProfile;
  main: boolean;
  /** Voice already chosen (locked or not). */
  current?: string | null;
  locked?: boolean;
}

/**
 * Suggestions for the whole cast. Main characters never share a voice: chosen voices are
 * reserved first, then each main character in order takes its best free voice.
 */
export function castSeries(chars: CastCharacter[], voices: CastVoice[], k = 3): Map<string, { suggestions: ScoredVoice[]; pick: string | null }> {
  const reserved = new Map<string, string>(); // voice -> main character
  for (const c of chars) if (c.main && c.current) reserved.set(c.current, c.id);
  const out = new Map<string, { suggestions: ScoredVoice[]; pick: string | null }>();
  for (const c of chars) {
    const exclude = new Set([...reserved].filter(([, owner]) => owner !== c.id).map(([v]) => v));
    const suggestions = suggestVoices(c.profile, voices, k, c.main ? exclude : new Set());
    let pick = c.current ?? suggestions[0]?.id ?? null;
    if (c.main && !c.current && pick) reserved.set(pick, c.id);
    if (!c.main && !c.current) pick = suggestions[0]?.id ?? null;
    out.set(c.id, { suggestions, pick });
  }
  return out;
}

/** The first N characters by bible order count as main (leads never share a voice). */
export const MAIN_CHARACTER_COUNT = 4;
