import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import { episodes, platformProfiles, workspaces } from "@/db/schema";
import type { WorkspaceSettings } from "@/db/schema";
import {
  buildChecklist,
  newlyDone,
  type Checklist,
  type OnboardingStepKey,
} from "@/lib/onboarding";
import { platformProfileInput, profileRow } from "@/lib/platform-presets";
import sampleBible from "@/lib/sample/bible.json";
import sampleBeats1 from "@/lib/sample/beats-1.json";
import sampleBeats2 from "@/lib/sample/beats-2.json";
import sampleEpisode1 from "@/lib/sample/episode-1.json";
import { scriptContentSchema } from "@/lib/schemas/script";
import { audit } from "./audit";
import { runBeatChain } from "./beats";
import { runBibleChain } from "./bible";
import { entitlementsFor } from "./billing/entitlements";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";
import type { GenerateRequest, GenerateResult } from "./llm";
import { saveVersion } from "./scripts";
import { createSeries } from "./series";

interface Actor {
  userId: string;
}
type Onboarding = NonNullable<WorkspaceSettings["onboarding"]>;

async function readOnboarding(workspaceId: string, database: DB): Promise<Onboarding> {
  const [ws] = await database
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!ws) throw new AppError("NOT_FOUND", "Workspace not found");
  return ws.settings.onboarding ?? {};
}

/** Merge into settings.onboarding atomically (other settings untouched). */
async function patchOnboarding(
  workspaceId: string,
  patch: (o: Onboarding) => Onboarding,
  database: DB,
) {
  return database.transaction(async (tx) => {
    const [ws] = await tx
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for("update");
    const next = patch(ws.settings.onboarding ?? {});
    await tx
      .update(workspaces)
      .set({
        settings: sql`coalesce(${workspaces.settings}, '{}'::jsonb) || jsonb_build_object('onboarding', ${JSON.stringify(next)}::jsonb)`,
      })
      .where(eq(workspaces.id, workspaceId));
    return next;
  });
}

/** What is true now, from the workspace's data. The sample series doesn't count as the user's own work. */
async function currentState(
  workspaceId: string,
  sampleId: string | null,
  database: DB,
): Promise<Record<OnboardingStepKey, boolean>> {
  const notSample = sampleId ? sql`and s.id <> ${sampleId}` : sql``;
  const r = await database.execute<Record<OnboardingStepKey, boolean>>(sql`
    select
      exists(select 1 from platform_profiles where workspace_id = ${workspaceId}) as profile,
      exists(select 1 from series s where s.workspace_id = ${workspaceId} and s.deleted_at is null ${notSample}) as series,
      exists(select 1 from bibles b join series s on s.id = b.series_id
             where s.workspace_id = ${workspaceId} and s.deleted_at is null ${notSample} and b.sections ? 'premise') as bible,
      exists(select 1 from episodes e join series s on s.id = e.series_id
             where s.workspace_id = ${workspaceId} and s.deleted_at is null ${notSample} and e.scores ? 'hook_score') as beats,
      exists(select 1 from script_versions v join episodes e on e.id = v.episode_id join series s on s.id = e.series_id
             where s.workspace_id = ${workspaceId} and s.deleted_at is null ${notSample}) as draft,
      (exists(select 1 from members where workspace_id = ${workspaceId} offset 1)
        or exists(select 1 from invites where workspace_id = ${workspaceId})) as invite,
      exists(select 1 from style_samples where workspace_id = ${workspaceId}) as style,
      exists(select 1 from localizations l join series s on s.id = l.series_id
             where s.workspace_id = ${workspaceId} ${notSample}) as localization
  `);
  const row = (
    Array.isArray(r)
      ? r[0]
      : (r as unknown as { rows: Record<OnboardingStepKey, boolean>[] }).rows[0]
  ) as Record<OnboardingStepKey, boolean>;
  return row;
}

export interface OnboardingView extends Checklist {
  dismissed: boolean;
  sampleSeriesId: string | null;
  /** The user's most recent series, for deep links into bible/beats/scripts. */
  seriesId: string | null;
}

/**
 * The checklist for the dashboard. Records when each step was first seen done, so activation
 * (sign-up to first scored beat map) can be measured later.
 */
export async function onboardingState(
  workspaceId: string,
  database: DB = defaultDb(),
  now = new Date(),
): Promise<OnboardingView> {
  let ob = await readOnboarding(workspaceId, database);
  const sampleId = ob.sample_series_id ?? null;
  const done = await currentState(workspaceId, sampleId, database);
  const fresh = newlyDone(done, ob.steps ?? {});
  if (fresh.length) {
    ob = await patchOnboarding(
      workspaceId,
      (o) => ({
        ...o,
        steps: {
          ...Object.fromEntries(fresh.map((k) => [k, now.toISOString()])),
          ...(o.steps ?? {}),
        },
      }),
      database,
    );
  }
  const e = await entitlementsFor(workspaceId, database, now);
  const studio = e.features.style_memory || e.features.localization;
  const notSample = sampleId ? sql`and id <> ${sampleId}` : sql``;
  const r = await database.execute<{ id: string }>(
    sql`select id from series where workspace_id = ${workspaceId} and deleted_at is null ${notSample} order by created_at desc limit 1`,
  );
  const latest = (Array.isArray(r) ? r : (r as unknown as { rows: { id: string }[] }).rows)[0];
  return {
    ...buildChecklist(done, ob.steps ?? {}, studio),
    dismissed: !!ob.dismissed,
    sampleSeriesId: sampleId,
    seriesId: latest?.id ?? null,
  };
}

export async function setOnboardingDismissed(
  actor: Actor,
  workspaceId: string,
  dismissed: boolean,
  database: DB = defaultDb(),
) {
  await patchOnboarding(workspaceId, (o) => ({ ...o, dismissed }), database);
  await audit(
    {
      workspaceId,
      actorId: actor.userId,
      action: dismissed ? "onboarding.dismissed" : "onboarding.restored",
      target: { type: "workspace", id: workspaceId },
    },
    database,
  );
}

export async function createPlatformProfile(
  actor: Actor,
  workspaceId: string,
  raw: unknown,
  database: DB = defaultDb(),
) {
  const input = platformProfileInput.parse(raw) as z.infer<typeof platformProfileInput>;
  try {
    return await database.transaction(async (tx) => {
      const [row] = await tx
        .insert(platformProfiles)
        .values({ workspace_id: workspaceId, ...profileRow(input) })
        .returning();
      await audit(
        {
          workspaceId,
          actorId: actor.userId,
          action: "platform_profile.created",
          target: { type: "platform_profile", id: row.id },
          payload: { name: row.name },
        },
        tx,
      );
      return row;
    });
  } catch (e) {
    if (
      (e as { code?: string; cause?: { code?: string } }).code === "23505" ||
      (e as { cause?: { code?: string } }).cause?.code === "23505"
    )
      throw new AppError("CONFLICT", "A profile with this name already exists");
    throw e;
  }
}

export async function deletePlatformProfile(
  actor: Actor,
  workspaceId: string,
  profileId: string,
  database: DB = defaultDb(),
) {
  const [row] = await database
    .delete(platformProfiles)
    .where(and(eq(platformProfiles.id, profileId), eq(platformProfiles.workspace_id, workspaceId)))
    .returning({ id: platformProfiles.id });
  if (!row) throw new AppError("NOT_FOUND", "Profile not found");
  await audit(
    {
      workspaceId,
      actorId: actor.userId,
      action: "platform_profile.deleted",
      target: { type: "platform_profile", id: profileId },
    },
    database,
  );
}

// ---------------------------------------------------------------------------
// Sample series: a full Hinglish example built from fixtures, with no model calls.
// ---------------------------------------------------------------------------

const SAMPLE_EPISODES = 12;

/** A stand-in gateway that answers each step from the sample fixtures. */
export function sampleGateway() {
  async function generateStructured<T>(
    req: GenerateRequest,
    schema: z.ZodType<T>,
  ): Promise<{ data: T; raw: GenerateResult }> {
    const content = req.messages.at(-1)?.content ?? "";
    let body: unknown;
    if (req.feature.startsWith("bible."))
      body = (sampleBible as Record<string, unknown>)[req.feature.slice(6)];
    else if (req.feature === "beats.allocate")
      body = {
        episodes: Array.from({ length: SAMPLE_EPISODES }, (_, i) => ({
          number: i + 1,
          act: 1 + Math.floor((i * 4) / SAMPLE_EPISODES),
          arc_role: i === 0 ? "setup" : i === SAMPLE_EPISODES - 1 ? "finale" : "escalation",
          focus: "Arjun's claim to Rajgarh",
        })),
      };
    else if (req.feature === "beats.generate")
      body = /episodes 1 to 10/.test(content) ? sampleBeats1 : sampleBeats2;
    else if (req.feature === "beats.score") {
      const numbers = [
        ...new Set([...content.matchAll(/"number":\s*(\d+)/g)].map((m) => Number(m[1]))),
      ];
      body = numbers.map((n) => ({
        number: n,
        hook_score: n === 5 ? 6.5 : 8,
        cliffhanger_score: n === 10 ? 9.5 : 7.5,
        novelty_score: n === 5 ? 6 : 8,
        issues: n === 5 ? ["Drop-off zone: repeats the ep 4 confrontation"] : [],
        fix_suggestion: n === 5 ? "Let Meera, not Arjun, find the forged report." : "",
      }));
    } else throw new AppError("INTERNAL", `Sample has no answer for ${req.feature}`);
    const text = JSON.stringify(body);
    const raw: GenerateResult = {
      text,
      inputTokens: 0,
      outputTokens: 0,
      provider: "anthropic",
      model: "sample",
      latencyMs: 0,
    };
    return { data: schema.parse(body), raw };
  }
  return { generateStructured };
}

/** Create the demo Hinglish series. It is excluded from plan limits and from the checklist. */
export async function loadSampleSeries(
  actor: Actor,
  workspace: { id: string; settings: WorkspaceSettings },
  database: DB = defaultDb(),
) {
  const existing = (await readOnboarding(workspace.id, database)).sample_series_id;
  if (existing) {
    const r = await database.execute<{ id: string }>(
      sql`select id from series where id = ${existing} and deleted_at is null`,
    );
    if ((Array.isArray(r) ? r : (r as unknown as { rows: unknown[] }).rows).length)
      return { seriesId: existing, created: false };
  }
  const s = await createSeries(
    actor,
    { id: workspace.id, settings: workspace.settings },
    {
      title: "Rajgarh Ka Waaris (sample)",
      concept: sampleBible.premise.logline_options[0],
      genre: "underdog_rise",
      tropes: [],
      language: "hinglish",
      script_system: "Latn",
    },
    database,
    { sample: true },
  );
  await patchOnboarding(workspace.id, (o) => ({ ...o, sample_series_id: s.id }), database);
  const gw = sampleGateway();
  const ctx = { workspaceId: workspace.id, seriesId: s.id, userId: actor.userId };
  await runBibleChain(ctx, { gateway: gw, database });
  await runBeatChain({ ...ctx, episodeCount: SAMPLE_EPISODES }, { gateway: gw, database });
  const [ep1] = await database
    .select({ id: episodes.id })
    .from(episodes)
    .where(and(eq(episodes.series_id, s.id), eq(episodes.number, 1)));
  if (ep1) {
    await saveVersion(database, {
      episodeId: ep1.id,
      content: scriptContentSchema.parse(sampleEpisode1),
      authorId: actor.userId,
      source: "ai",
      aiSharePct: 100,
      metadata: { sample: true },
      label: "Sample draft",
    });
    await database.update(episodes).set({ status: "draft" }).where(eq(episodes.id, ep1.id));
  }
  return { seriesId: s.id, created: true };
}
