/** Platform profile presets and input schema (client-safe). */
import { z } from "zod";

export const PLATFORM_PRESETS = [
  { key: "standard", name: "Standard", episode_seconds_min: 75, episode_seconds_max: 105, episode_count: 60, paywall_episode: 11 },
  { key: "short", name: "Short", episode_seconds_min: 35, episode_seconds_max: 55, episode_count: 80, paywall_episode: 10 },
  { key: "branded", name: "Branded", episode_seconds_min: 50, episode_seconds_max: 70, episode_count: 10, paywall_episode: 0 },
] as const;
export type PresetKey = (typeof PLATFORM_PRESETS)[number]["key"];

/**
 * paywall_episode 0 means no paywall (branded content): every episode is free.
 * Otherwise free_episodes = paywall_episode - 1.
 */
export const platformProfileInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    episode_seconds_min: z.number().int().min(15).max(300),
    episode_seconds_max: z.number().int().min(15).max(300),
    episode_count: z.number().int().min(1).max(200),
    paywall_episode: z.number().int().min(0).max(30),
  })
  .refine((v) => v.episode_seconds_min <= v.episode_seconds_max, { message: "Minimum length must not exceed maximum", path: ["episode_seconds_min"] })
  .refine((v) => v.paywall_episode === 0 || v.paywall_episode <= v.episode_count, { message: "Paywall must fall inside the series", path: ["paywall_episode"] });
export type PlatformProfileInput = z.infer<typeof platformProfileInput>;

export function profileRow(input: PlatformProfileInput) {
  const noPaywall = input.paywall_episode === 0;
  return {
    name: input.name,
    episode_seconds_min: input.episode_seconds_min,
    episode_seconds_max: input.episode_seconds_max,
    episode_count: input.episode_count,
    // The DB requires a paywall episode; no-paywall profiles put it past the last episode.
    paywall_episode: noPaywall ? input.episode_count + 1 : input.paywall_episode,
    free_episodes: noPaywall ? input.episode_count : input.paywall_episode - 1,
  };
}

export function presetInput(key: PresetKey): PlatformProfileInput {
  const p = PLATFORM_PRESETS.find((x) => x.key === key)!;
  const { key: _k, ...rest } = p;
  return { ...rest };
}
