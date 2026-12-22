import "server-only";
import type { WorkspaceSettings } from "@/db/schema";
import { FEATURE_KEYS, PROVIDER_IDS, type FeatureKey, type ProviderId, type Route } from "./types";

/**
 * Model names live here (config), not in provider code. Keep in sync with
 * config/llm-pricing.json. Checked against vendor docs on 2026-12-14.
 */
export const MODELS = {
  anthropic: { best: "claude-opus-5-5", fast: "claude-haiku-5-5" },
  openai: { best: "gpt-6.2-sol", fast: "gpt-6-luna", embed: "text-embedding-3-small" },
  google: { best: "gemini-3.1-pro-preview", fast: "gemini-3.8-flash" },
  sarvam: { best: "sarvam-105b" },
} as const;

const A = { provider: "anthropic", model: MODELS.anthropic.best } as const;
const O = { provider: "openai", model: MODELS.openai.best } as const;
const G = { provider: "google", model: MODELS.google.best } as const;
const S = { provider: "sarvam", model: MODELS.sarvam.best } as const;
const CHEAP = [
  { provider: "anthropic", model: MODELS.anthropic.fast },
  { provider: "openai", model: MODELS.openai.fast },
  { provider: "google", model: MODELS.google.fast },
] as const;

/** Languages where Sarvam handles the colloquial register pass. */
export const SARVAM_REGISTER_LANGS = ["ta", "te", "kn", "ml", "bn", "mr"];

const DRAFTING: Route[] = [A, O, G];
const EVALUATING: Route[] = [O, G, A]; // a different family from the drafting model first

export const DEFAULT_ROUTES: Record<FeatureKey, Route[]> = {
  "bible.premise": DRAFTING,
  "bible.characters": DRAFTING,
  "bible.world_arc": DRAFTING,
  "bible.twists": DRAFTING,
  "bible.glossary": DRAFTING,
  "bible.consistency": DRAFTING,
  "beats.allocate": DRAFTING,
  "beats.generate": DRAFTING,
  "beats.score": EVALUATING,
  "beats.fix": DRAFTING,
  "script.draft": DRAFTING,
  "script.register_pass": [{ ...S, when: { languages: SARVAM_REGISTER_LANGS } }, A],
  "script.continuity": [G, A],
  "script.rewrite_selection": DRAFTING,
  "eval.episode": EVALUATING,
  "eval.series": EVALUATING,
  "loc.translate": [S, A],
  "loc.rephrase_fit": [...CHEAP],
  "hookcheck.public": [...CHEAP],
  "embed.style": [{ provider: "openai", model: MODELS.openai.embed }],
  "style.classify": [...CHEAP],
  "script.summary": [...CHEAP],
  "export.shotlist": [...CHEAP],
  "loc.voice_profile": [...CHEAP],
};

function isValidRoute(r: unknown): r is Route {
  const x = r as Route;
  return (
    !!x && typeof x.model === "string" && x.model.length > 0 &&
    (PROVIDER_IDS as readonly string[]).includes(x.provider)
  );
}

/**
 * Ordered routes for a feature and language. Workspace overrides (settings.routing[feature])
 * replace the defaults for that feature. Routes with a `when.languages` filter apply only to
 * those languages. Optionally drops providers that are not configured.
 */
export function resolveRoute(
  feature: FeatureKey,
  language: string | undefined,
  settings: Pick<WorkspaceSettings, "routing"> | null | undefined,
  available?: ReadonlySet<ProviderId>,
): Route[] {
  if (!(FEATURE_KEYS as readonly string[]).includes(feature)) throw new Error(`Unknown feature ${feature}`);
  const override = settings?.routing?.[feature];
  const base: Route[] =
    Array.isArray(override) && override.length > 0 && override.every(isValidRoute)
      ? (override as Route[])
      : DEFAULT_ROUTES[feature];
  return base.filter((r) => {
    if (r.when?.languages && (!language || !r.when.languages.includes(language))) return false;
    if (available && !available.has(r.provider)) return false;
    return true;
  });
}
