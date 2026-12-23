import "server-only";
import { PostHog } from "posthog-node";
import { logger } from "./logger";

/**
 * Product analytics (PostHog), server-side. Every event is grouped by workspace.
 * Never send script text: properties are filtered to short scalars with safe names.
 */
export const ANALYTICS_EVENTS = [
  "series_created",
  "bible_generated",
  "beats_generated",
  "beat_fix_accepted",
  "beat_fix_rejected",
  "episode_drafted",
  "episode_submitted",
  "episode_approved",
  "doctor_run",
  "suggestion_accepted",
  "export_created",
  "localization_started",
  "line_approved",
  "line_edited",
  "dub_completed",
  "lipsync_completed",
  "credits_purchased",
  "plan_changed",
  "hookcheck_used",
] as const;
export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number];

/** Events a signed-in browser may report (UI-only decisions the server never sees). */
export const CLIENT_EVENTS = ["beat_fix_rejected"] as const satisfies readonly AnalyticsEvent[];

export type Props = Record<string, string | number | boolean | null>;

export interface AnalyticsSink {
  capture(e: { distinctId: string; event: AnalyticsEvent; properties: Props; groups?: Record<string, string> }): void;
  groupIdentify?(g: { groupType: string; groupKey: string; properties: Props }): void;
  shutdown?(): Promise<void>;
}

// Names that could carry script or personal text are dropped whatever their value.
const UNSAFE_KEY = /text|content|script|body|prompt|dialogue|line_text|excerpt|comment|note|email|phone|name|title|logline|concept|premise|summary|reason|message/i;
const MAX_STRING = 64;

export function sanitizeProps(input: Record<string, unknown> | undefined): Props {
  const out: Props = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    if (UNSAFE_KEY.test(k)) continue;
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "boolean" || v === null) out[k] = v;
    else if (typeof v === "string" && [...v].length <= MAX_STRING && !/\s{2,}|\n/.test(v)) out[k] = v;
  }
  return out;
}

let sink: AnalyticsSink | null | undefined;

function defaultSink(): AnalyticsSink | null {
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key || process.env.NODE_ENV === "test") return null;
  const client = new PostHog(key, { host: process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com", flushAt: 20, flushInterval: 10_000 });
  return {
    capture: (e) => client.capture(e),
    groupIdentify: (g) => client.groupIdentify(g),
    shutdown: () => client.shutdown(),
  };
}

/** Swap the destination (tests, or null to disable). */
export function setAnalyticsSink(s: AnalyticsSink | null | undefined) {
  sink = s;
}

function current(): AnalyticsSink | null {
  if (sink === undefined) sink = defaultSink();
  return sink;
}

/** Fire and forget. Never throws. */
export function track(event: AnalyticsEvent, ctx: { userId?: string | null; workspaceId?: string | null; distinctId?: string; props?: Record<string, unknown> }) {
  try {
    const s = current();
    if (!s) return;
    const distinctId = ctx.distinctId ?? ctx.userId ?? (ctx.workspaceId ? `workspace:${ctx.workspaceId}` : "anonymous");
    s.capture({
      distinctId,
      event,
      properties: { ...sanitizeProps(ctx.props), ...(ctx.workspaceId ? { workspace_id: ctx.workspaceId } : {}), source: "server" },
      groups: ctx.workspaceId ? { workspace: ctx.workspaceId } : undefined,
    });
  } catch (err) {
    logger.warn({ err, event }, "analytics capture failed");
  }
}

export function identifyWorkspace(workspaceId: string, props: Record<string, unknown>) {
  try {
    current()?.groupIdentify?.({ groupType: "workspace", groupKey: workspaceId, properties: sanitizeProps(props) });
  } catch (err) {
    logger.warn({ err }, "analytics group identify failed");
  }
}

/** Audit actions that are also product events. Anything not listed here isn't tracked. */
const FROM_AUDIT: Record<string, AnalyticsEvent> = {
  "series.created": "series_created",
  "bible.generated": "bible_generated",
  "beats.generated": "beats_generated",
  "script.drafted": "episode_drafted",
  "episode.submit": "episode_submitted",
  "eval.episode": "doctor_run",
  "eval.series": "doctor_run",
  "eval.comment_accepted": "suggestion_accepted",
  "export.srt": "export_created",
  "export.created": "export_created",
  "localization.started": "localization_started",
  "translation.approve": "line_approved",
  "translation.approve_unflagged": "line_approved",
  "translation.edit": "line_edited",
  "dub.completed": "dub_completed",
  "lipsync.done": "lipsync_completed",
  "billing.pack_paid": "credits_purchased",
  "billing.subscription_started": "plan_changed",
  "billing.subscription.activated": "plan_changed",
  "billing.subscription.halted": "plan_changed",
  "billing.subscription.cancelled": "plan_changed",
  "billing.subscription.completed": "plan_changed",
  "billing.subscription_cancelled": "plan_changed",
  "billing.seats_changed": "plan_changed",
};

export function eventForAudit(action: string): AnalyticsEvent | null {
  if (/^export\.[a-z]+$/.test(action)) return "export_created";
  return FROM_AUDIT[action] ?? null;
}

/** Called by audit(): forwards the mapped events with only safe payload fields. */
export function trackAudit(input: { workspaceId?: string | null; actorId?: string | null; action: string; payload?: Record<string, unknown> }) {
  const event = eventForAudit(input.action);
  if (!event) return;
  const p = input.payload ?? {};
  const props: Record<string, unknown> = { action: input.action };
  for (const k of ["language", "genre", "episodes", "approved", "kind", "type", "scope", "plan", "seats", "minutes", "overall", "model", "count", "segments", "mode", "export_kind"]) if (k in p) props[k] = p[k];
  if (input.action === "eval.series") props.scope = "series";
  if (input.action === "eval.episode") props.scope = "episode";
  if (event === "export_created") props.type = input.action.slice("export.".length);
  track(event, { userId: input.actorId, workspaceId: input.workspaceId, props });
}
