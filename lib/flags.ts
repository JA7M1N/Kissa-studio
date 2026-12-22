/** Feature flags live in workspace.settings.flags (jsonb). Client-safe. */
export const FLAGS = ["regional_v1", "voice_cloning", "stt_alignment", "lipsync_beta", "c2pa"] as const;
export type FlagKey = (typeof FLAGS)[number] | (string & {});

export function hasFlag(settings: { flags?: Record<string, boolean> } | null | undefined, key: FlagKey): boolean {
  return settings?.flags?.[key] === true;
}
