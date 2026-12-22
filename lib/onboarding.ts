/** First-run checklist (client-safe). Labels live in messages/<locale>.json under onboarding.steps. */
export const ONBOARDING_STEPS = [
  { key: "profile", studio: false },
  { key: "series", studio: false },
  { key: "bible", studio: false },
  { key: "beats", studio: false },
  { key: "draft", studio: false },
  { key: "invite", studio: false },
  { key: "style", studio: true },
  { key: "localization", studio: true },
] as const;
export type OnboardingStepKey = (typeof ONBOARDING_STEPS)[number]["key"];

export interface ChecklistStep {
  key: OnboardingStepKey;
  done: boolean;
  doneAt: string | null;
}

export interface Checklist {
  steps: ChecklistStep[];
  done: number;
  total: number;
  complete: boolean;
  /** The first step not yet done. */
  next: OnboardingStepKey | null;
}

/**
 * Build the checklist. `done` is what is true now; `seen` is when each step was first seen done
 * (kept in settings.onboarding.steps, so a step stays ticked if its data is later deleted).
 * Studio-only steps appear when the plan has style memory or localization.
 */
export function buildChecklist(
  done: Partial<Record<OnboardingStepKey, boolean>>,
  seen: Partial<Record<string, string>>,
  studio: boolean,
): Checklist {
  const steps = ONBOARDING_STEPS.filter((s) => studio || !s.studio).map((s) => {
    const at = seen[s.key] ?? null;
    return { key: s.key, done: !!done[s.key] || !!at, doneAt: at };
  });
  const n = steps.filter((s) => s.done).length;
  return { steps, done: n, total: steps.length, complete: n === steps.length, next: steps.find((s) => !s.done)?.key ?? null };
}

/** Steps newly done that have no timestamp yet. */
export function newlyDone(done: Partial<Record<OnboardingStepKey, boolean>>, seen: Partial<Record<string, string>>): OnboardingStepKey[] {
  return ONBOARDING_STEPS.map((s) => s.key).filter((k) => done[k] && !seen[k]);
}

/** Where each step is done in the app. */
export function stepHref(key: OnboardingStepKey, slug: string, seriesId?: string | null): string {
  const series = seriesId ? `/w/${slug}/series/${seriesId}` : `/w/${slug}/series`;
  switch (key) {
    case "profile":
      return `/w/${slug}/settings/platforms`;
    case "series":
      return `/w/${slug}/series/new`;
    case "bible":
      return seriesId ? `${series}/bible` : series;
    case "beats":
      return seriesId ? `${series}/beats` : series;
    case "draft":
      return seriesId ? `${series}/episodes` : series;
    case "invite":
      return `/w/${slug}/settings/members`;
    case "style":
      return `/w/${slug}/settings/style-memory`;
    case "localization":
      return seriesId ? `${series}/localize` : series;
  }
}
