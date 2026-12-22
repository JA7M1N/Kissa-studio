/** Public Hook Checker (client-safe). */
import { z } from "zod";
import { CORE_LANGUAGES, LANGUAGE_LABELS, REGIONAL_LANGUAGES } from "./series-options";
import { graphemes, nfc } from "./text";

export const HOOKCHECK_MAX_GRAPHEMES = 2500;
export const HOOKCHECK_DAILY_LIMIT = 5;
export const HOOKCHECK_LANGUAGES = [...CORE_LANGUAGES, ...REGIONAL_LANGUAGES] as const;
export const DEVICE_COOKIE = "kissa_device";

export const hookCheckInput = z.object({
  text: z
    .string()
    .transform((t) => nfc(t).trim())
    .refine((t) => graphemes(t).length > 0, "Paste an episode script")
    .refine((t) => graphemes(t).length <= HOOKCHECK_MAX_GRAPHEMES, `Keep it to one episode (${HOOKCHECK_MAX_GRAPHEMES.toLocaleString("en-IN")} characters)`),
  language: z.enum(HOOKCHECK_LANGUAGES),
  episode_number: z.number().int().min(1).max(200),
  /** 0 = no paywall. */
  paywall_episode: z.number().int().min(0).max(30),
  turnstile_token: z.string().max(4096).optional(),
});
export type HookCheckInput = z.infer<typeof hookCheckInput>;

/** What the reviewer should weigh for this episode's position in the series. */
export function positionNote(episode: number, paywall: number): string {
  const notes: string[] = [];
  if (episode === 1) notes.push("Episode 1 must sell the whole series: the hook has to land in the first 3 seconds and set up the central conflict.");
  if (episode >= 4 && episode <= 7) notes.push("This is in the drop-off zone (episodes 4–7): it needs a fresh twist or escalation, not a repeat of earlier beats.");
  if (paywall > 0 && episode === paywall - 1)
    notes.push("This is the last free episode before the paywall: it needs the strongest half-reveal cliffhanger of the series.");
  if (paywall > 0 && episode >= paywall) notes.push("This episode is behind the paywall: viewers have paid, so the opening should pay off the last cliffhanger quickly.");
  return notes.join(" ") || "A mid-series episode: hook in 3 seconds, escalate or reveal, end on a cliffhanger.";
}

export function languageLabel(lang: string) {
  return LANGUAGE_LABELS[lang] ?? lang;
}

/** Overall score shown on the share card: mean of hook and cliffhanger, rounded. */
export function overallScore(hook: number, cliffhanger: number) {
  return Math.round((hook + cliffhanger) / 2);
}
