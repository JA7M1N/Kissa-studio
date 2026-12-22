import "server-only";
import { assertLanguage, assertSeriesSlot } from "./billing/entitlements";
import { and, asc, count, desc, eq, isNull, sql } from "drizzle-orm";
import { bibles, episodes, platformProfiles, series } from "@/db/schema";
import type { PlatformProfile, Series } from "@/db/types";
import { hasFlag } from "@/lib/flags";
import { createSeriesInput, DEFAULT_SCRIPT, REGIONAL_LANGUAGES } from "@/lib/series-options";
import { graphemes, nfc } from "@/lib/text";
import { audit } from "./audit";
import { db as defaultDb, type DB } from "./db";
import { AppError } from "./errors";

interface Actor {
  userId: string;
}

/** Format defaults used when a series has no platform profile. */
export const DEFAULT_FORMAT = {
  episode_count: 60,
  episode_seconds_min: 60,
  episode_seconds_max: 120,
  free_episodes: 10,
  paywall_episode: 11,
} as const;
export type SeriesFormat = { -readonly [K in keyof typeof DEFAULT_FORMAT]: number };

export function formatFor(profile: Pick<PlatformProfile, keyof SeriesFormat> | null | undefined): SeriesFormat {
  if (!profile) return { ...DEFAULT_FORMAT };
  return {
    episode_count: profile.episode_count,
    episode_seconds_min: profile.episode_seconds_min,
    episode_seconds_max: profile.episode_seconds_max,
    free_episodes: profile.free_episodes,
    paywall_episode: profile.paywall_episode,
  };
}

export async function createSeries(
  actor: Actor,
  workspace: { id: string; settings: { flags?: Record<string, boolean> } },
  raw: unknown,
  database: DB = defaultDb(),
  opts: { sample?: boolean } = {},
): Promise<Series> {
  const input = createSeriesInput.parse(raw);
  // The onboarding sample series doesn't use a plan slot.
  if (!opts.sample) await assertSeriesSlot(workspace.id, database);
  await assertLanguage(workspace.id, input.language, database);
  if ((REGIONAL_LANGUAGES as readonly string[]).includes(input.language) && !hasFlag(workspace.settings, "regional_v1")) {
    throw new AppError("FORBIDDEN", "Regional languages are not enabled for this workspace yet");
  }
  if (input.platform_profile_id) {
    const [p] = await database
      .select({ id: platformProfiles.id })
      .from(platformProfiles)
      .where(and(eq(platformProfiles.id, input.platform_profile_id), eq(platformProfiles.workspace_id, workspace.id)))
      .limit(1);
    if (!p) throw new AppError("BAD_REQUEST", "Unknown platform profile");
  }
  const scriptSystem =
    input.language === "hinglish" ? (input.script_system ?? "Latn") : DEFAULT_SCRIPT[input.language];
  return database.transaction(async (tx) => {
    const [row] = await tx
      .insert(series)
      .values({
        workspace_id: workspace.id,
        title: input.title ? nfc(input.title) : null,
        concept: nfc(input.concept),
        genre: input.genre,
        tropes: input.tropes,
        language: input.language,
        script_system: scriptSystem,
        register: input.register,
        platform_profile_id: input.platform_profile_id ?? null,
        content_rules: input.content_rules,
        adapt_from: input.adapt_from ? nfc(input.adapt_from) : null,
      })
      .returning();
    await tx.insert(bibles).values({ series_id: row.id, sections: {} });
    await audit(
      {
        workspaceId: workspace.id,
        actorId: actor.userId,
        action: "series.created",
        target: { type: "series", id: row.id },
        payload: { language: row.language, genre: row.genre },
      },
      tx,
    );
    return row;
  });
}

export async function listSeries(workspaceId: string, database: DB = defaultDb()) {
  const rows = await database
    .select({
      id: series.id,
      title: series.title,
      logline: series.logline,
      concept: series.concept,
      language: series.language,
      genre: series.genre,
      status: series.status,
      created_at: series.created_at,
      planned: count(episodes.id),
      approved: sql<number>`count(${episodes.id}) filter (where ${episodes.status} = 'approved')`.mapWith(Number),
    })
    .from(series)
    .leftJoin(episodes, eq(episodes.series_id, series.id))
    .where(and(eq(series.workspace_id, workspaceId), isNull(series.deleted_at)))
    .groupBy(series.id)
    .orderBy(desc(series.created_at));
  return rows;
}

/** Load a series that belongs to the workspace, with its platform format. NOT_FOUND otherwise. */
export async function getSeries(workspaceId: string, seriesId: string, database: DB = defaultDb()) {
  if (!/^[0-9a-f-]{36}$/i.test(seriesId)) throw new AppError("NOT_FOUND", "Series not found");
  const [row] = await database
    .select({ series, profile: platformProfiles })
    .from(series)
    .leftJoin(platformProfiles, eq(platformProfiles.id, series.platform_profile_id))
    .where(and(eq(series.id, seriesId), eq(series.workspace_id, workspaceId), isNull(series.deleted_at)))
    .limit(1);
  if (!row) throw new AppError("NOT_FOUND", "Series not found");
  const format = formatFor(row.profile);
  if (row.series.paywall_override) {
    format.paywall_episode = row.series.paywall_override;
    format.free_episodes = row.series.paywall_override - 1;
  }
  return { ...row.series, format };
}
export type SeriesWithFormat = Awaited<ReturnType<typeof getSeries>>;

export async function listPlatformProfiles(workspaceId: string, database: DB = defaultDb()) {
  return database
    .select()
    .from(platformProfiles)
    .where(eq(platformProfiles.workspace_id, workspaceId))
    .orderBy(asc(platformProfiles.name));
}

/** Display title: the title, else the first logline option, else the concept. */
export function seriesDisplayTitle(s: { title: string | null; logline?: string | null; concept?: string | null }) {
  const t = s.title ?? s.logline ?? s.concept ?? "Untitled series";
  const g = graphemes(t);
  return g.length > 80 ? `${g.slice(0, 77).join("")}…` : t;
}
