/**
 * Kissa Studio data model (Drizzle). Conventions:
 * - uuid pk default gen_random_uuid(); created_at/updated_at timestamptz (UTC).
 * - Money in integer paise; durations in integer ms.
 * - user ids reference Supabase auth.users (FKs added in a SQL migration because
 *   the auth schema is owned by Supabase).
 * - RLS policies live in SQL migrations (see db/migrations/*_rls.sql).
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

// ---------------------------------------------------------------------------
// Shared column helpers
// ---------------------------------------------------------------------------
const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const ts = (name: string) => timestamp(name, { withTimezone: true });
const base = () => ({ id: id(), created_at: createdAt(), updated_at: updatedAt() });

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------
export const roleEnum = pgEnum("member_role", [
  "owner",
  "admin",
  "head_writer",
  "writer",
  "localization",
  "reviewer",
  "viewer",
]);
export const seriesStatusEnum = pgEnum("series_status", [
  "draft",
  "writing",
  "review",
  "approved",
  "localizing",
  "delivered",
]);
export const glossaryKindEnum = pgEnum("glossary_kind", ["name", "place", "term", "catchphrase"]);
export const episodeStatusEnum = pgEnum("episode_status", [
  "planned",
  "drafting",
  "draft",
  "in_review",
  "approved",
]);
export const scriptSourceEnum = pgEnum("script_source", ["human", "ai", "mixed"]);
export const evalTargetEnum = pgEnum("eval_target", ["beat", "episode", "series"]);
export const consentTypeEnum = pgEnum("consent_type", [
  "voice",
  "likeness",
  "style_corpus",
  "writer_ip",
]);
export const localizationStatusEnum = pgEnum("localization_status", [
  "translating",
  "reviewing",
  "casting",
  "dubbing",
  "qa",
  "delivered",
]);
export const lineStatusEnum = pgEnum("translated_line_status", [
  "draft",
  "approved",
  "edited",
  "flagged",
]);
export const voiceProviderEnum = pgEnum("voice_provider", ["sarvam", "navana", "elevenlabs"]);
export const assetKindEnum = pgEnum("media_asset_kind", [
  "video",
  "mne",
  "dialogue_stem",
  "mix",
  "srt",
  "pdf",
  "fountain",
  "xlsx",
  "zip",
  "voice_sample",
  "consent_doc",
  "other",
]);
export const takedownStatusEnum = pgEnum("takedown_status", ["open", "actioned", "rejected"]);
export const llmCallStatusEnum = pgEnum("llm_call_status", ["ok", "error", "fallback"]);
export const creditReasonEnum = pgEnum("credit_reason", [
  "purchase",
  "plan_grant",
  "usage",
  "refund",
  "adjustment",
]);

// ---------------------------------------------------------------------------
// Workspaces & membership
// ---------------------------------------------------------------------------
export type WorkspaceSettings = {
  flags?: Record<string, boolean>;
  routing?: Record<string, Array<{ provider: string; model: string }>>;
  default_language?: string;
  monthly_llm_budget_paise?: number;
  studio_type?: "production_house" | "regional_studio" | "agency" | "freelance_writer";
  speech_rates?: Record<string, number>;
  /** Subtitle line limits in graphemes per script, e.g. {"Deva": 36}. */
  subtitle_line_limits?: Record<string, number>;
  /** Subtitle reading-speed caps in graphemes/second per language. */
  reading_speeds?: Record<string, number>;
  /** Translation length flag threshold (target/source graphemes), default 1.25. */
  loc_length_ratio?: number;
  /** First-run checklist: when each step was first seen done (ISO), sample series, dismissal. */
  onboarding?: { steps?: Record<string, string>; sample_series_id?: string; dismissed?: boolean };
  /** Internal workspace that owns public tools (Hook Checker) LLM usage. */
  system?: boolean;
};

export const workspaces = pgTable("workspaces", {
  ...base(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  plan: text("plan").notNull().default("trial"),
  settings: jsonb("settings").$type<WorkspaceSettings>().notNull().default({}),
  credit_balance_ms: bigint("credit_balance_ms", { mode: "number" }).notNull().default(0),
  gstin: text("gstin"),
  trial_ends_at: ts("trial_ends_at").default(sql`now() + interval '14 days'`),
  /** Invoice details: {name, address, state (2-digit GST state code), email}. */
  billing: jsonb("billing").$type<WorkspaceBilling>().notNull().default({}),
  /** Owner asked to delete: hidden at once, hard-deleted (DB rows + storage) after purge_after. */
  deleted_at: ts("deleted_at"),
  purge_after: ts("purge_after"),
});

export type WorkspaceBilling = { name?: string; address?: string; state?: string; email?: string };

export const members = pgTable(
  "members",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    user_id: uuid("user_id").notNull(),
    role: roleEnum("role").notNull(),
  },
  (t) => [
    uniqueIndex("members_workspace_user_uq").on(t.workspace_id, t.user_id),
    index("members_user_idx").on(t.user_id),
  ],
);

export const invites = pgTable(
  "invites",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: roleEnum("role").notNull(),
    token: text("token").notNull().unique(),
    invited_by: uuid("invited_by"),
    expires_at: ts("expires_at").notNull(),
    accepted_at: ts("accepted_at"),
    accepted_by: uuid("accepted_by"),
  },
  (t) => [index("invites_workspace_idx").on(t.workspace_id)],
);

export const platformProfiles = pgTable(
  "platform_profiles",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    episode_seconds_min: integer("episode_seconds_min").notNull(),
    episode_seconds_max: integer("episode_seconds_max").notNull(),
    episode_count: integer("episode_count").notNull(),
    free_episodes: integer("free_episodes").notNull(),
    paywall_episode: integer("paywall_episode").notNull(),
    content_rules: jsonb("content_rules").notNull().default({}),
    delivery_spec: jsonb("delivery_spec").notNull().default({}),
  },
  (t) => [
    index("platform_profiles_workspace_idx").on(t.workspace_id),
    uniqueIndex("platform_profiles_workspace_name_uq").on(t.workspace_id, t.name),
    check("platform_profiles_seconds_ck", sql`${t.episode_seconds_min} <= ${t.episode_seconds_max}`),
  ],
);

// ---------------------------------------------------------------------------
// Writers' room
// ---------------------------------------------------------------------------
export type SeriesRegister = {
  formality?: "formal" | "everyday" | "street";
  setting?: "metro" | "small-town" | "rural";
  generation?: "genz" | "millennial" | "older";
  code_mix_pct?: number;
  profanity?: "none" | "mild" | "platform";
  dialect?: "none" | "bhojpuri" | "haryanvi" | "rajasthani";
};

export const series = pgTable(
  "series",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    title: text("title"),
    logline: text("logline"),
    concept: text("concept"),
    content_rules: text("content_rules").array().notNull().default(sql`'{}'::text[]`),
    adapt_from: text("adapt_from"),
    /** Per-series paywall episode (8–12) chosen in the paywall planner; overrides the profile. */
    paywall_override: integer("paywall_override"),
    genre: text("genre"),
    tropes: text("tropes").array().notNull().default(sql`'{}'::text[]`),
    language: text("language").notNull(),
    script_system: text("script_system"),
    register: jsonb("register").$type<SeriesRegister>().notNull().default({}),
    platform_profile_id: uuid("platform_profile_id").references(() => platformProfiles.id, {
      onDelete: "set null",
    }),
    status: seriesStatusEnum("status").notNull().default("draft"),
    deleted_at: ts("deleted_at"),
  },
  (t) => [
    index("series_workspace_idx").on(t.workspace_id),
    index("series_platform_profile_idx").on(t.platform_profile_id),
  ],
);

export const bibles = pgTable("bibles", {
  ...base(),
  series_id: uuid("series_id")
    .notNull()
    .unique()
    .references(() => series.id, { onDelete: "cascade" }),
  sections: jsonb("sections").notNull().default({}),
  locked_sections: text("locked_sections").array().notNull().default(sql`'{}'::text[]`),
  version: integer("version").notNull().default(1),
});

export const characters = pgTable(
  "characters",
  {
    ...base(),
    series_id: uuid("series_id")
      .notNull()
      .references(() => series.id, { onDelete: "cascade" }),
    name_native: text("name_native").notNull(),
    name_roman: text("name_roman").notNull(),
    archetype: text("archetype"),
    want: text("want"),
    need: text("need"),
    secret: text("secret"),
    speech_style: text("speech_style"),
    age: integer("age"),
    gender: text("gender"),
    relationships: jsonb("relationships").notNull().default([]),
    sort: integer("sort").notNull().default(0),
    /** Target voice attributes from 'loc.voice_profile' (computed once, used for casting). */
    voice_profile: jsonb("voice_profile").$type<Record<string, unknown>>(),
  },
  (t) => [index("characters_series_idx").on(t.series_id)],
);

export const glossaryTerms = pgTable(
  "glossary_terms",
  {
    ...base(),
    series_id: uuid("series_id")
      .notNull()
      .references(() => series.id, { onDelete: "cascade" }),
    term_native: text("term_native").notNull(),
    term_roman: text("term_roman"),
    kind: glossaryKindEnum("kind").notNull(),
    do_not_translate: boolean("do_not_translate").notNull().default(false),
    translations: jsonb("translations").$type<Record<string, string>>().notNull().default({}),
  },
  (t) => [index("glossary_terms_series_idx").on(t.series_id)],
);

export const episodes = pgTable(
  "episodes",
  {
    ...base(),
    series_id: uuid("series_id")
      .notNull()
      .references(() => series.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    title: text("title"),
    beat: jsonb("beat").notNull().default({}),
    scores: jsonb("scores").notNull().default({}),
    status: episodeStatusEnum("status").notNull().default("planned"),
    assignee_id: uuid("assignee_id"),
    /** ≤120-word recap used as the rolling "story so far" for later episodes. */
    summary: text("summary"),
    /** Soft edit lock: one editor at a time, refreshed by heartbeat, can be taken over. */
    edit_lock_user: uuid("edit_lock_user"),
    edit_lock_at: ts("edit_lock_at"),
    current_version_id: uuid("current_version_id").references(
      (): AnyPgColumn => scriptVersions.id,
      { onDelete: "set null" },
    ),
  },
  (t) => [
    uniqueIndex("episodes_series_number_uq").on(t.series_id, t.number),
    index("episodes_assignee_idx").on(t.assignee_id),
    index("episodes_current_version_idx").on(t.current_version_id),
  ],
);

export const scriptVersions = pgTable(
  "script_versions",
  {
    ...base(),
    episode_id: uuid("episode_id")
      .notNull()
      .references((): AnyPgColumn => episodes.id, { onDelete: "cascade" }),
    version_no: integer("version_no").notNull(),
    content: jsonb("content").notNull(),
    plain_text: text("plain_text").notNull().default(""),
    language: text("language").notNull(),
    author_id: uuid("author_id"),
    source: scriptSourceEnum("source").notNull(),
    ai_share_pct: integer("ai_share_pct").notNull().default(0),
    label: text("label"),
    metadata: jsonb("metadata").notNull().default({}),
  },
  (t) => [
    uniqueIndex("script_versions_episode_version_uq").on(t.episode_id, t.version_no),
    check("script_versions_ai_share_ck", sql`${t.ai_share_pct} between 0 and 100`),
  ],
);

export const comments = pgTable(
  "comments",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    episode_id: uuid("episode_id")
      .notNull()
      .references(() => episodes.id, { onDelete: "cascade" }),
    version_id: uuid("version_id").references(() => scriptVersions.id, { onDelete: "set null" }),
    block_id: text("block_id"),
    quote: text("quote"),
    author_id: uuid("author_id"),
    guest: jsonb("guest"),
    body: text("body").notNull(),
    resolved_at: ts("resolved_at"),
    parent_id: uuid("parent_id").references((): AnyPgColumn => comments.id, {
      onDelete: "cascade",
    }),
  },
  (t) => [
    index("comments_workspace_idx").on(t.workspace_id),
    index("comments_episode_idx").on(t.episode_id),
    index("comments_version_idx").on(t.version_id),
    index("comments_parent_idx").on(t.parent_id),
  ],
);

export const evaluations = pgTable(
  "evaluations",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    target_type: evalTargetEnum("target_type").notNull(),
    target_id: uuid("target_id").notNull(),
    rubric_version: text("rubric_version").notNull(),
    scores: jsonb("scores").notNull(),
    comments: jsonb("comments").notNull().default([]),
    overall: numeric("overall", { precision: 4, scale: 2 }),
    model: text("model").notNull(),
  },
  (t) => [
    index("evaluations_workspace_idx").on(t.workspace_id),
    index("evaluations_target_idx").on(t.target_type, t.target_id),
  ],
);

// ---------------------------------------------------------------------------
// Consent & style memory
// ---------------------------------------------------------------------------
export const consentRecords = pgTable(
  "consent_records",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    type: consentTypeEnum("type").notNull(),
    subject_name: text("subject_name").notNull(),
    subject_contact: text("subject_contact"),
    scope: jsonb("scope").notNull().default({}),
    document_asset_id: uuid("document_asset_id").references((): AnyPgColumn => mediaAssets.id, {
      onDelete: "set null",
    }),
    signed_at: ts("signed_at").notNull(),
    expires_at: ts("expires_at"),
    revoked_at: ts("revoked_at"),
    created_by: uuid("created_by"),
  },
  (t) => [
    index("consent_records_workspace_idx").on(t.workspace_id),
    index("consent_records_document_idx").on(t.document_asset_id),
  ],
);

export const styleSamples = pgTable(
  "style_samples",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    consent_record_id: uuid("consent_record_id")
      .notNull()
      .references(() => consentRecords.id, { onDelete: "cascade" }),
    language: text("language").notNull(),
    genre: text("genre"),
    scene_type: text("scene_type"),
    text: text("text").notNull(),
    embedding: vector("embedding", { dimensions: 1536 }),
    source_filename: text("source_filename"),
    asset_id: uuid("asset_id").references((): AnyPgColumn => mediaAssets.id, { onDelete: "cascade" }),
  },
  (t) => [
    index("style_samples_workspace_idx").on(t.workspace_id),
    index("style_samples_asset_idx").on(t.asset_id),
    index("style_samples_consent_idx").on(t.consent_record_id),
    index("style_samples_workspace_language_idx").on(t.workspace_id, t.language),
    index("style_samples_embedding_hnsw").using("hnsw", t.embedding.op("vector_cosine_ops")),
  ],
);

// ---------------------------------------------------------------------------
// Localization
// ---------------------------------------------------------------------------
export const localizations = pgTable(
  "localizations",
  {
    ...base(),
    series_id: uuid("series_id")
      .notNull()
      .references(() => series.id, { onDelete: "cascade" }),
    target_language: text("target_language").notNull(),
    status: localizationStatusEnum("status").notNull().default("translating"),
    reviewer_id: uuid("reviewer_id"),
    /** Names and do-not-translate terms rendered in the target script, kept consistent across episodes. */
    name_map: jsonb("name_map").$type<Record<string, string>>().notNull().default({}),
  },
  (t) => [
    index("localizations_series_idx").on(t.series_id),
    uniqueIndex("localizations_series_language_uq").on(t.series_id, t.target_language),
  ],
);

export const translatedLines = pgTable(
  "translated_lines",
  {
    ...base(),
    localization_id: uuid("localization_id")
      .notNull()
      .references(() => localizations.id, { onDelete: "cascade" }),
    episode_id: uuid("episode_id")
      .notNull()
      .references(() => episodes.id, { onDelete: "cascade" }),
    block_id: text("block_id").notNull(),
    source_text: text("source_text").notNull(),
    target_text: text("target_text"),
    status: lineStatusEnum("status").notNull().default("draft"),
    flags: text("flags").array().notNull().default(sql`'{}'::text[]`),
    notes: text("notes"),
    /** Set when a person changes the machine translation (for "accepted unedited" KPIs). */
    edited_at: ts("edited_at"),
  },
  (t) => [
    index("translated_lines_localization_idx").on(t.localization_id),
    index("translated_lines_episode_idx").on(t.episode_id),
  ],
);

export const mediaAssets = pgTable(
  "media_assets",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    series_id: uuid("series_id").references(() => series.id, { onDelete: "set null" }),
    episode_id: uuid("episode_id").references(() => episodes.id, { onDelete: "set null" }),
    kind: assetKindEnum("kind").notNull(),
    storage_key: text("storage_key").notNull(),
    mime: text("mime").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    duration_ms: integer("duration_ms"),
    checksum_sha256: text("checksum_sha256"),
    language: text("language"),
    metadata: jsonb("metadata").notNull().default({}),
    disabled_at: ts("disabled_at"),
  },
  (t) => [
    index("media_assets_workspace_idx").on(t.workspace_id),
    index("media_assets_series_idx").on(t.series_id),
    index("media_assets_episode_idx").on(t.episode_id),
  ],
);

export const voices = pgTable(
  "voices",
  {
    ...base(),
    workspace_id: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    provider: voiceProviderEnum("provider").notNull(),
    provider_voice_id: text("provider_voice_id").notNull(),
    display_name: text("display_name").notNull(),
    language: text("language").notNull(),
    attributes: jsonb("attributes").notNull().default({}),
    sample_asset_id: uuid("sample_asset_id").references(() => mediaAssets.id, {
      onDelete: "set null",
    }),
    /** Storage key of the 10-second sample for global (library) voices, which have no workspace asset. */
    sample_key: text("sample_key"),
    is_cloned: boolean("is_cloned").notNull().default(false),
    consent_record_id: uuid("consent_record_id").references(() => consentRecords.id, {
      onDelete: "restrict",
    }),
    active: boolean("active").notNull().default(true),
  },
  (t) => [
    index("voices_workspace_idx").on(t.workspace_id),
    index("voices_sample_asset_idx").on(t.sample_asset_id),
    index("voices_consent_idx").on(t.consent_record_id),
    uniqueIndex("voices_global_vendor_uq")
      .on(t.provider, t.provider_voice_id, t.language)
      .where(sql`${t.workspace_id} IS NULL`),
    check(
      "voices_cloned_requires_consent_ck",
      sql`${t.is_cloned} = false OR ${t.consent_record_id} IS NOT NULL`,
    ),
  ],
);

export const voiceCastings = pgTable(
  "voice_castings",
  {
    ...base(),
    series_id: uuid("series_id")
      .notNull()
      .references(() => series.id, { onDelete: "cascade" }),
    character_id: uuid("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    language: text("language").notNull(),
    voice_id: uuid("voice_id")
      .notNull()
      .references(() => voices.id, { onDelete: "restrict" }),
    locked: boolean("locked").notNull().default(false),
  },
  (t) => [
    uniqueIndex("voice_castings_series_character_language_uq").on(
      t.series_id,
      t.character_id,
      t.language,
    ),
    index("voice_castings_character_idx").on(t.character_id),
    index("voice_castings_voice_idx").on(t.voice_id),
  ],
);

const mediaJobColumns = () => ({
  ...base(),
  workspace_id: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  episode_id: uuid("episode_id")
    .notNull()
    .references(() => episodes.id, { onDelete: "cascade" }),
  localization_id: uuid("localization_id")
    .notNull()
    .references(() => localizations.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("queued"),
  cost_paise: integer("cost_paise").notNull().default(0),
  output_asset_id: uuid("output_asset_id").references(() => mediaAssets.id, {
    onDelete: "set null",
  }),
  logs: jsonb("logs").notNull().default([]),
  started_at: ts("started_at"),
  finished_at: ts("finished_at"),
});

export const dubJobs = pgTable("dub_jobs", mediaJobColumns(), (t) => [
  index("dub_jobs_workspace_idx").on(t.workspace_id),
  index("dub_jobs_episode_idx").on(t.episode_id),
  index("dub_jobs_localization_idx").on(t.localization_id),
  index("dub_jobs_output_idx").on(t.output_asset_id),
]);

export const lipsyncJobs = pgTable(
  "lipsync_jobs",
  {
    ...mediaJobColumns(),
    segments: jsonb("segments").notNull().default([]),
    provider_job_id: text("provider_job_id"),
  },
  (t) => [
    index("lipsync_jobs_workspace_idx").on(t.workspace_id),
    index("lipsync_jobs_episode_idx").on(t.episode_id),
    index("lipsync_jobs_localization_idx").on(t.localization_id),
    index("lipsync_jobs_output_idx").on(t.output_asset_id),
  ],
);

// ---------------------------------------------------------------------------
// Compliance
// ---------------------------------------------------------------------------
export const complianceManifests = pgTable("compliance_manifests", {
  ...base(),
  asset_id: uuid("asset_id")
    .notNull()
    .unique()
    .references(() => mediaAssets.id, { onDelete: "cascade" }),
  label_applied: boolean("label_applied").notNull().default(false),
  metadata_embedded: boolean("metadata_embedded").notNull().default(false),
  ai_components: jsonb("ai_components").notNull().default([]),
  consent_ids: uuid("consent_ids").array().notNull().default(sql`'{}'::uuid[]`),
  user_declaration: jsonb("user_declaration").notNull().default({}),
  sha256: text("sha256"),
  /** The full provenance record embedded in the file (and written as a sidecar for SRTs). */
  provenance: jsonb("provenance").notNull().default({}),
});

export const takedownRequests = pgTable(
  "takedown_requests",
  {
    ...base(),
    workspace_id: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    asset_id: uuid("asset_id").references(() => mediaAssets.id, { onDelete: "set null" }),
    complainant_name: text("complainant_name").notNull(),
    complainant_email: text("complainant_email").notNull(),
    reason: text("reason").notNull(),
    evidence_url: text("evidence_url"),
    received_at: ts("received_at").notNull().defaultNow(),
    // India IT Rules 2026: 2-hour SLA for deepfake complaints. A trigger keeps this at
    // received_at + 2 hours (timestamptz arithmetic is not immutable, so no generated column).
    sla_due_at: ts("sla_due_at")
      .notNull()
      .default(sql`now() + interval '2 hours'`),
    actioned_at: ts("actioned_at"),
    status: takedownStatusEnum("status").notNull().default("open"),
    notes: text("notes"),
    /** Link to the asset as the complainant saw it, or a description when there is no link. */
    asset_ref: text("asset_ref"),
    description: text("description"),
    /** {text, at, ip?}: the complainant's good-faith declaration. */
    declaration: jsonb("declaration").notNull().default({}),
    source: text("source").notNull().default("web"),
    decision_reason: text("decision_reason"),
    actioned_by: uuid("actioned_by"),
    alerted_at: ts("alerted_at"),
    escalated_at: ts("escalated_at"),
  },
  (t) => [
    index("takedown_requests_workspace_idx").on(t.workspace_id),
    index("takedown_requests_asset_idx").on(t.asset_id),
    index("takedown_requests_status_sla_idx").on(t.status, t.sla_due_at),
  ],
);

// ---------------------------------------------------------------------------
// LLM usage, billing, audit
// ---------------------------------------------------------------------------
export const llmCalls = pgTable(
  "llm_calls",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    user_id: uuid("user_id"),
    feature: text("feature").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    prompt_id: text("prompt_id"),
    prompt_version: text("prompt_version"),
    input_tokens: integer("input_tokens").notNull().default(0),
    output_tokens: integer("output_tokens").notNull().default(0),
    cost_paise: integer("cost_paise").notNull().default(0),
    latency_ms: integer("latency_ms").notNull().default(0),
    status: llmCallStatusEnum("status").notNull(),
    error: text("error"),
    /** For cost per series (set from the request or the job's series). */
    series_id: uuid("series_id"),
  },
  (t) => [index("llm_calls_workspace_created_idx").on(t.workspace_id, t.created_at), index("llm_calls_series_idx").on(t.series_id)],
);

/** Every TTS / voice-clone vendor call, for cost and debugging. */
export const ttsCalls = pgTable(
  "tts_calls",
  {
    ...base(),
    workspace_id: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    user_id: uuid("user_id"),
    provider: voiceProviderEnum("provider").notNull(),
    model: text("model").notNull(),
    voice_id: text("voice_id"),
    purpose: text("purpose").notNull().default("tts"),
    chars: integer("chars").notNull().default(0),
    cost_paise: integer("cost_paise").notNull().default(0),
    duration_ms: integer("duration_ms").notNull().default(0),
    latency_ms: integer("latency_ms").notNull().default(0),
    status: llmCallStatusEnum("status").notNull(),
    error: text("error"),
    series_id: uuid("series_id"),
  },
  (t) => [index("tts_calls_workspace_created_idx").on(t.workspace_id, t.created_at), index("tts_calls_series_idx").on(t.series_id)],
);

export const creditLedger = pgTable(
  "credit_ledger",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    delta_ms: bigint("delta_ms", { mode: "number" }).notNull(),
    reason: creditReasonEnum("reason").notNull(),
    ref_type: text("ref_type"),
    ref_id: uuid("ref_id"),
    balance_after_ms: bigint("balance_after_ms", { mode: "number" }).notNull(),
    /** External reference (Razorpay ids, reservation ids); grants are unique per ref. */
    ref: text("ref"),
    tier: text("tier"),
    /** Grants only: included minutes expire at period end (non-rolling). */
    expires_at: ts("expires_at"),
    /** Grants only: what is left of this lot (usage consumes soonest-expiring lots first). */
    remaining_ms: bigint("remaining_ms", { mode: "number" }),
    note: text("note"),
  },
  (t) => [
    index("credit_ledger_workspace_created_idx").on(t.workspace_id, t.created_at),
    uniqueIndex("credit_ledger_grant_ref_uq")
      .on(t.workspace_id, t.reason, t.ref)
      .where(sql`${t.reason} IN ('purchase', 'plan_grant') AND ${t.ref} IS NOT NULL`),
    index("credit_ledger_lots_idx").on(t.workspace_id, t.expires_at).where(sql`${t.remaining_ms} > 0`),
  ],
);

/** Holds on credits while a dub or lip-sync job runs. Balance = ledger - active holds. */
export const creditReservations = pgTable(
  "credit_reservations",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    ref: text("ref").notNull().unique(),
    tier: text("tier").notNull(),
    ms: bigint("ms", { mode: "number" }).notNull(),
    status: text("status").notNull().default("active"),
    committed_ms: bigint("committed_ms", { mode: "number" }),
  },
  (t) => [index("credit_reservations_workspace_status_idx").on(t.workspace_id, t.status)],
);

/** Razorpay Orders for credit packs. */
export const creditOrders = pgTable(
  "credit_orders",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    razorpay_order_id: text("razorpay_order_id").notNull().unique(),
    pack_code: text("pack_code").notNull(),
    minutes: integer("minutes").notNull(),
    amount_paise: integer("amount_paise").notNull(),
    status: text("status").notNull().default("created"),
    created_by: uuid("created_by"),
  },
  (t) => [index("credit_orders_workspace_idx").on(t.workspace_id)],
);

/** Every webhook delivery we accepted, by provider event id (idempotency). */
export const webhookEvents = pgTable("webhook_events", {
  id: text("id").primaryKey(),
  provider: text("provider").notNull(),
  event: text("event").notNull(),
  payload: jsonb("payload").notNull().default({}),
  received_at: ts("received_at").notNull().defaultNow(),
  processed_at: ts("processed_at"),
  error: text("error"),
});

/** Public (no-login) tool usage. Script text and fixes are purged after 24 h; scores stay. */
export const publicUsage = pgTable(
  "public_usage",
  {
    id: id(),
    created_at: createdAt(),
    tool: text("tool").notNull(),
    ip_hash: text("ip_hash").notNull(),
    device_id: text("device_id").notNull(),
    language: text("language"),
    episode_number: integer("episode_number"),
    paywall_episode: integer("paywall_episode"),
    hook_score: real("hook_score"),
    cliffhanger_score: real("cliffhanger_score"),
    script_text: text("script_text"),
    result: jsonb("result"),
    purged_at: ts("purged_at"),
  },
  (t) => [
    index("public_usage_ip_idx").on(t.tool, t.ip_hash, t.created_at),
    index("public_usage_device_idx").on(t.tool, t.device_id, t.created_at),
  ],
);

/** Fixed-window counters for rate limits (AI endpoints per user and per workspace). */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    window_start: ts("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.window_start] })],
);

/** Demo requests from the landing page. */
export const leads = pgTable("leads", {
  id: id(),
  created_at: createdAt(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  phone: text("phone"),
  studio: text("studio").notNull(),
  role: text("role").notNull(),
  platforms: text("platforms").array().notNull().default(sql`'{}'::text[]`),
  monthly_series: text("monthly_series").notNull(),
  languages: text("languages").array().notNull().default(sql`'{}'::text[]`),
  locale: text("locale").notNull().default("en"),
  ip_hash: text("ip_hash"),
  notified_at: ts("notified_at"),
});

export const subscriptions = pgTable(
  "subscriptions",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    razorpay_subscription_id: text("razorpay_subscription_id").unique(),
    plan_code: text("plan_code").notNull(),
    seats: integer("seats").notNull().default(1),
    status: text("status").notNull(),
    current_period_end: ts("current_period_end"),
    current_period_start: ts("current_period_start"),
    razorpay_plan_id: text("razorpay_plan_id"),
    interval: text("interval").notNull().default("monthly"),
    cancel_at_period_end: boolean("cancel_at_period_end").notNull().default(false),
    short_url: text("short_url"),
  },
  (t) => [index("subscriptions_workspace_idx").on(t.workspace_id)],
);

export const invoices = pgTable(
  "invoices",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    razorpay_payment_id: text("razorpay_payment_id").unique(),
    amount_paise: integer("amount_paise").notNull(),
    gst_paise: integer("gst_paise").notNull().default(0),
    description: text("description"),
    pdf_asset_id: uuid("pdf_asset_id").references(() => mediaAssets.id, { onDelete: "set null" }),
    /** KS/2026-27/000001, sequential per financial year. */
    number: text("number").unique(),
    taxable_paise: integer("taxable_paise").notNull().default(0),
    cgst_paise: integer("cgst_paise").notNull().default(0),
    sgst_paise: integer("sgst_paise").notNull().default(0),
    igst_paise: integer("igst_paise").notNull().default(0),
    place_of_supply: text("place_of_supply"),
    /** Snapshot of the buyer at invoice time: {name, gstin, address, state, email}. */
    customer: jsonb("customer").notNull().default({}),
    razorpay_order_id: text("razorpay_order_id"),
    razorpay_subscription_id: text("razorpay_subscription_id"),
    emailed_at: ts("emailed_at"),
  },
  (t) => [
    index("invoices_workspace_idx").on(t.workspace_id),
    index("invoices_pdf_asset_idx").on(t.pdf_asset_id),
  ],
);

export const auditLog = pgTable(
  "audit_log",
  {
    ...base(),
    workspace_id: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    actor_id: uuid("actor_id"),
    action: text("action").notNull(),
    target_type: text("target_type"),
    target_id: text("target_id"),
    payload: jsonb("payload").notNull().default({}),
  },
  (t) => [index("audit_log_workspace_created_idx").on(t.workspace_id, t.created_at)],
);

/** In-app notifications (mentions, review requests, approvals). */
export const notifications = pgTable(
  "notifications",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    user_id: uuid("user_id").notNull(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull().default({}),
    read_at: ts("read_at"),
  },
  (t) => [index("notifications_user_idx").on(t.user_id, t.read_at, t.created_at)],
);

/** Public, expiring, read-only client review links (token stored hashed). */
export const reviewLinks = pgTable(
  "review_links",
  {
    ...base(),
    workspace_id: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    series_id: uuid("series_id")
      .notNull()
      .references(() => series.id, { onDelete: "cascade" }),
    token_hash: text("token_hash").notNull(),
    episode_ids: uuid("episode_ids").array().notNull(),
    expires_at: ts("expires_at").notNull(),
    revoked_at: ts("revoked_at"),
    created_by: uuid("created_by"),
  },
  (t) => [uniqueIndex("review_links_token_uq").on(t.token_hash), index("review_links_series_idx").on(t.series_id)],
);

/** Progress (0–100) reported by worker jobs, read by GET /api/jobs/:id. */
export const jobProgress = pgTable("job_progress", {
  job_id: uuid("job_id").primaryKey(),
  progress: integer("progress").notNull().default(0),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
