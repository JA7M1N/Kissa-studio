CREATE TYPE "public"."media_asset_kind" AS ENUM('video', 'mne', 'dialogue_stem', 'mix', 'srt', 'pdf', 'fountain', 'xlsx', 'zip', 'voice_sample', 'consent_doc', 'other');--> statement-breakpoint
CREATE TYPE "public"."consent_type" AS ENUM('voice', 'likeness', 'style_corpus', 'writer_ip');--> statement-breakpoint
CREATE TYPE "public"."credit_reason" AS ENUM('purchase', 'plan_grant', 'usage', 'refund', 'adjustment');--> statement-breakpoint
CREATE TYPE "public"."episode_status" AS ENUM('planned', 'drafting', 'draft', 'in_review', 'approved');--> statement-breakpoint
CREATE TYPE "public"."eval_target" AS ENUM('beat', 'episode', 'series');--> statement-breakpoint
CREATE TYPE "public"."glossary_kind" AS ENUM('name', 'place', 'term', 'catchphrase');--> statement-breakpoint
CREATE TYPE "public"."translated_line_status" AS ENUM('draft', 'approved', 'edited', 'flagged');--> statement-breakpoint
CREATE TYPE "public"."llm_call_status" AS ENUM('ok', 'error', 'fallback');--> statement-breakpoint
CREATE TYPE "public"."localization_status" AS ENUM('translating', 'reviewing', 'casting', 'dubbing', 'qa', 'delivered');--> statement-breakpoint
CREATE TYPE "public"."member_role" AS ENUM('owner', 'admin', 'head_writer', 'writer', 'localization', 'reviewer', 'viewer');--> statement-breakpoint
CREATE TYPE "public"."script_source" AS ENUM('human', 'ai', 'mixed');--> statement-breakpoint
CREATE TYPE "public"."series_status" AS ENUM('draft', 'writing', 'review', 'approved', 'localizing', 'delivered');--> statement-breakpoint
CREATE TYPE "public"."takedown_status" AS ENUM('open', 'actioned', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."voice_provider" AS ENUM('sarvam', 'navana', 'elevenlabs');--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid,
	"actor_id" uuid,
	"action" text NOT NULL,
	"target_type" text,
	"target_id" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bibles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"series_id" uuid NOT NULL,
	"sections" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"locked_sections" text[] DEFAULT '{}'::text[] NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "bibles_series_id_unique" UNIQUE("series_id")
);
--> statement-breakpoint
CREATE TABLE "characters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"series_id" uuid NOT NULL,
	"name_native" text NOT NULL,
	"name_roman" text NOT NULL,
	"archetype" text,
	"want" text,
	"need" text,
	"secret" text,
	"speech_style" text,
	"age" integer,
	"gender" text,
	"relationships" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"episode_id" uuid NOT NULL,
	"version_id" uuid,
	"block_id" text,
	"quote" text,
	"author_id" uuid,
	"guest" jsonb,
	"body" text NOT NULL,
	"resolved_at" timestamp with time zone,
	"parent_id" uuid
);
--> statement-breakpoint
CREATE TABLE "compliance_manifests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"asset_id" uuid NOT NULL,
	"label_applied" boolean DEFAULT false NOT NULL,
	"metadata_embedded" boolean DEFAULT false NOT NULL,
	"ai_components" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"consent_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"user_declaration" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sha256" text,
	CONSTRAINT "compliance_manifests_asset_id_unique" UNIQUE("asset_id")
);
--> statement-breakpoint
CREATE TABLE "consent_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"type" "consent_type" NOT NULL,
	"subject_name" text NOT NULL,
	"subject_contact" text,
	"scope" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"document_asset_id" uuid,
	"signed_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "credit_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"delta_ms" bigint NOT NULL,
	"reason" "credit_reason" NOT NULL,
	"ref_type" text,
	"ref_id" uuid,
	"balance_after_ms" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dub_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"episode_id" uuid NOT NULL,
	"localization_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"cost_paise" integer DEFAULT 0 NOT NULL,
	"output_asset_id" uuid,
	"logs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "episodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"series_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text,
	"beat" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scores" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "episode_status" DEFAULT 'planned' NOT NULL,
	"assignee_id" uuid,
	"current_version_id" uuid
);
--> statement-breakpoint
CREATE TABLE "evaluations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"target_type" "eval_target" NOT NULL,
	"target_id" uuid NOT NULL,
	"rubric_version" text NOT NULL,
	"scores" jsonb NOT NULL,
	"comments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"overall" numeric(4, 2),
	"model" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "glossary_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"series_id" uuid NOT NULL,
	"term_native" text NOT NULL,
	"term_roman" text,
	"kind" "glossary_kind" NOT NULL,
	"do_not_translate" boolean DEFAULT false NOT NULL,
	"translations" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" "member_role" NOT NULL,
	"token" text NOT NULL,
	"invited_by" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by" uuid,
	CONSTRAINT "invites_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"razorpay_payment_id" text,
	"amount_paise" integer NOT NULL,
	"gst_paise" integer DEFAULT 0 NOT NULL,
	"description" text,
	"pdf_asset_id" uuid,
	CONSTRAINT "invoices_razorpay_payment_id_unique" UNIQUE("razorpay_payment_id")
);
--> statement-breakpoint
CREATE TABLE "job_progress" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lipsync_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"episode_id" uuid NOT NULL,
	"localization_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"cost_paise" integer DEFAULT 0 NOT NULL,
	"output_asset_id" uuid,
	"logs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"segments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"provider_job_id" text
);
--> statement-breakpoint
CREATE TABLE "llm_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid,
	"feature" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"prompt_id" text,
	"prompt_version" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cost_paise" integer DEFAULT 0 NOT NULL,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"status" "llm_call_status" NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "localizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"series_id" uuid NOT NULL,
	"target_language" text NOT NULL,
	"status" "localization_status" DEFAULT 'translating' NOT NULL,
	"reviewer_id" uuid
);
--> statement-breakpoint
CREATE TABLE "media_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"series_id" uuid,
	"episode_id" uuid,
	"kind" "media_asset_kind" NOT NULL,
	"storage_key" text NOT NULL,
	"mime" text NOT NULL,
	"bytes" bigint NOT NULL,
	"duration_ms" integer,
	"checksum_sha256" text,
	"language" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"disabled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "member_role" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"episode_seconds_min" integer NOT NULL,
	"episode_seconds_max" integer NOT NULL,
	"episode_count" integer NOT NULL,
	"free_episodes" integer NOT NULL,
	"paywall_episode" integer NOT NULL,
	"content_rules" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"delivery_spec" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "platform_profiles_seconds_ck" CHECK ("platform_profiles"."episode_seconds_min" <= "platform_profiles"."episode_seconds_max")
);
--> statement-breakpoint
CREATE TABLE "script_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"episode_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"content" jsonb NOT NULL,
	"plain_text" text DEFAULT '' NOT NULL,
	"language" text NOT NULL,
	"author_id" uuid,
	"source" "script_source" NOT NULL,
	"ai_share_pct" integer DEFAULT 0 NOT NULL,
	"label" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "script_versions_ai_share_ck" CHECK ("script_versions"."ai_share_pct" between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"title" text,
	"logline" text,
	"genre" text,
	"tropes" text[] DEFAULT '{}'::text[] NOT NULL,
	"language" text NOT NULL,
	"script_system" text,
	"register" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"platform_profile_id" uuid,
	"status" "series_status" DEFAULT 'draft' NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "style_samples" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"consent_record_id" uuid NOT NULL,
	"language" text NOT NULL,
	"genre" text,
	"scene_type" text,
	"text" text NOT NULL,
	"embedding" vector(1536),
	"source_filename" text
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"razorpay_subscription_id" text,
	"plan_code" text NOT NULL,
	"seats" integer DEFAULT 1 NOT NULL,
	"status" text NOT NULL,
	"current_period_end" timestamp with time zone,
	CONSTRAINT "subscriptions_razorpay_subscription_id_unique" UNIQUE("razorpay_subscription_id")
);
--> statement-breakpoint
CREATE TABLE "takedown_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid,
	"asset_id" uuid,
	"complainant_name" text NOT NULL,
	"complainant_email" text NOT NULL,
	"reason" text NOT NULL,
	"evidence_url" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sla_due_at" timestamp with time zone DEFAULT now() + interval '2 hours' NOT NULL,
	"actioned_at" timestamp with time zone,
	"status" "takedown_status" DEFAULT 'open' NOT NULL,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "translated_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"localization_id" uuid NOT NULL,
	"episode_id" uuid NOT NULL,
	"block_id" text NOT NULL,
	"source_text" text NOT NULL,
	"target_text" text,
	"status" "translated_line_status" DEFAULT 'draft' NOT NULL,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "voice_castings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"series_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"language" text NOT NULL,
	"voice_id" uuid NOT NULL,
	"locked" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "voices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid,
	"provider" "voice_provider" NOT NULL,
	"provider_voice_id" text NOT NULL,
	"display_name" text NOT NULL,
	"language" text NOT NULL,
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sample_asset_id" uuid,
	"is_cloned" boolean DEFAULT false NOT NULL,
	"consent_record_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "voices_cloned_requires_consent_ck" CHECK ("voices"."is_cloned" = false OR "voices"."consent_record_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"plan" text DEFAULT 'trial' NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"credit_balance_ms" bigint DEFAULT 0 NOT NULL,
	"gstin" text,
	CONSTRAINT "workspaces_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bibles" ADD CONSTRAINT "bibles_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_version_id_script_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."script_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_parent_id_comments_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compliance_manifests" ADD CONSTRAINT "compliance_manifests_asset_id_media_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."media_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_document_asset_id_media_assets_id_fk" FOREIGN KEY ("document_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dub_jobs" ADD CONSTRAINT "dub_jobs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dub_jobs" ADD CONSTRAINT "dub_jobs_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dub_jobs" ADD CONSTRAINT "dub_jobs_localization_id_localizations_id_fk" FOREIGN KEY ("localization_id") REFERENCES "public"."localizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dub_jobs" ADD CONSTRAINT "dub_jobs_output_asset_id_media_assets_id_fk" FOREIGN KEY ("output_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episodes" ADD CONSTRAINT "episodes_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episodes" ADD CONSTRAINT "episodes_current_version_id_script_versions_id_fk" FOREIGN KEY ("current_version_id") REFERENCES "public"."script_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evaluations" ADD CONSTRAINT "evaluations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "glossary_terms" ADD CONSTRAINT "glossary_terms_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_pdf_asset_id_media_assets_id_fk" FOREIGN KEY ("pdf_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lipsync_jobs" ADD CONSTRAINT "lipsync_jobs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lipsync_jobs" ADD CONSTRAINT "lipsync_jobs_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lipsync_jobs" ADD CONSTRAINT "lipsync_jobs_localization_id_localizations_id_fk" FOREIGN KEY ("localization_id") REFERENCES "public"."localizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lipsync_jobs" ADD CONSTRAINT "lipsync_jobs_output_asset_id_media_assets_id_fk" FOREIGN KEY ("output_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calls" ADD CONSTRAINT "llm_calls_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "localizations" ADD CONSTRAINT "localizations_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_profiles" ADD CONSTRAINT "platform_profiles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "script_versions" ADD CONSTRAINT "script_versions_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_platform_profile_id_platform_profiles_id_fk" FOREIGN KEY ("platform_profile_id") REFERENCES "public"."platform_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "style_samples" ADD CONSTRAINT "style_samples_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "style_samples" ADD CONSTRAINT "style_samples_consent_record_id_consent_records_id_fk" FOREIGN KEY ("consent_record_id") REFERENCES "public"."consent_records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takedown_requests" ADD CONSTRAINT "takedown_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takedown_requests" ADD CONSTRAINT "takedown_requests_asset_id_media_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "translated_lines" ADD CONSTRAINT "translated_lines_localization_id_localizations_id_fk" FOREIGN KEY ("localization_id") REFERENCES "public"."localizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "translated_lines" ADD CONSTRAINT "translated_lines_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_castings" ADD CONSTRAINT "voice_castings_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_castings" ADD CONSTRAINT "voice_castings_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_castings" ADD CONSTRAINT "voice_castings_voice_id_voices_id_fk" FOREIGN KEY ("voice_id") REFERENCES "public"."voices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voices" ADD CONSTRAINT "voices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voices" ADD CONSTRAINT "voices_sample_asset_id_media_assets_id_fk" FOREIGN KEY ("sample_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voices" ADD CONSTRAINT "voices_consent_record_id_consent_records_id_fk" FOREIGN KEY ("consent_record_id") REFERENCES "public"."consent_records"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_workspace_created_idx" ON "audit_log" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "characters_series_idx" ON "characters" USING btree ("series_id");--> statement-breakpoint
CREATE INDEX "comments_workspace_idx" ON "comments" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "comments_episode_idx" ON "comments" USING btree ("episode_id");--> statement-breakpoint
CREATE INDEX "comments_version_idx" ON "comments" USING btree ("version_id");--> statement-breakpoint
CREATE INDEX "comments_parent_idx" ON "comments" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "consent_records_workspace_idx" ON "consent_records" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "consent_records_document_idx" ON "consent_records" USING btree ("document_asset_id");--> statement-breakpoint
CREATE INDEX "credit_ledger_workspace_created_idx" ON "credit_ledger" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "dub_jobs_workspace_idx" ON "dub_jobs" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "dub_jobs_episode_idx" ON "dub_jobs" USING btree ("episode_id");--> statement-breakpoint
CREATE INDEX "dub_jobs_localization_idx" ON "dub_jobs" USING btree ("localization_id");--> statement-breakpoint
CREATE INDEX "dub_jobs_output_idx" ON "dub_jobs" USING btree ("output_asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "episodes_series_number_uq" ON "episodes" USING btree ("series_id","number");--> statement-breakpoint
CREATE INDEX "episodes_assignee_idx" ON "episodes" USING btree ("assignee_id");--> statement-breakpoint
CREATE INDEX "episodes_current_version_idx" ON "episodes" USING btree ("current_version_id");--> statement-breakpoint
CREATE INDEX "evaluations_workspace_idx" ON "evaluations" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "evaluations_target_idx" ON "evaluations" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "glossary_terms_series_idx" ON "glossary_terms" USING btree ("series_id");--> statement-breakpoint
CREATE INDEX "invites_workspace_idx" ON "invites" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "invoices_workspace_idx" ON "invoices" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "invoices_pdf_asset_idx" ON "invoices" USING btree ("pdf_asset_id");--> statement-breakpoint
CREATE INDEX "lipsync_jobs_workspace_idx" ON "lipsync_jobs" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "lipsync_jobs_episode_idx" ON "lipsync_jobs" USING btree ("episode_id");--> statement-breakpoint
CREATE INDEX "lipsync_jobs_localization_idx" ON "lipsync_jobs" USING btree ("localization_id");--> statement-breakpoint
CREATE INDEX "lipsync_jobs_output_idx" ON "lipsync_jobs" USING btree ("output_asset_id");--> statement-breakpoint
CREATE INDEX "llm_calls_workspace_created_idx" ON "llm_calls" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "localizations_series_idx" ON "localizations" USING btree ("series_id");--> statement-breakpoint
CREATE UNIQUE INDEX "localizations_series_language_uq" ON "localizations" USING btree ("series_id","target_language");--> statement-breakpoint
CREATE INDEX "media_assets_workspace_idx" ON "media_assets" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "media_assets_series_idx" ON "media_assets" USING btree ("series_id");--> statement-breakpoint
CREATE INDEX "media_assets_episode_idx" ON "media_assets" USING btree ("episode_id");--> statement-breakpoint
CREATE UNIQUE INDEX "members_workspace_user_uq" ON "members" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "members_user_idx" ON "members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "platform_profiles_workspace_idx" ON "platform_profiles" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_profiles_workspace_name_uq" ON "platform_profiles" USING btree ("workspace_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "script_versions_episode_version_uq" ON "script_versions" USING btree ("episode_id","version_no");--> statement-breakpoint
CREATE INDEX "series_workspace_idx" ON "series" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "series_platform_profile_idx" ON "series" USING btree ("platform_profile_id");--> statement-breakpoint
CREATE INDEX "style_samples_workspace_idx" ON "style_samples" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "style_samples_consent_idx" ON "style_samples" USING btree ("consent_record_id");--> statement-breakpoint
CREATE INDEX "style_samples_workspace_language_idx" ON "style_samples" USING btree ("workspace_id","language");--> statement-breakpoint
CREATE INDEX "style_samples_embedding_hnsw" ON "style_samples" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "subscriptions_workspace_idx" ON "subscriptions" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "takedown_requests_workspace_idx" ON "takedown_requests" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "takedown_requests_asset_idx" ON "takedown_requests" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "takedown_requests_status_sla_idx" ON "takedown_requests" USING btree ("status","sla_due_at");--> statement-breakpoint
CREATE INDEX "translated_lines_localization_idx" ON "translated_lines" USING btree ("localization_id");--> statement-breakpoint
CREATE INDEX "translated_lines_episode_idx" ON "translated_lines" USING btree ("episode_id");--> statement-breakpoint
CREATE UNIQUE INDEX "voice_castings_series_character_language_uq" ON "voice_castings" USING btree ("series_id","character_id","language");--> statement-breakpoint
CREATE INDEX "voice_castings_character_idx" ON "voice_castings" USING btree ("character_id");--> statement-breakpoint
CREATE INDEX "voice_castings_voice_idx" ON "voice_castings" USING btree ("voice_id");--> statement-breakpoint
CREATE INDEX "voices_workspace_idx" ON "voices" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "voices_sample_asset_idx" ON "voices" USING btree ("sample_asset_id");--> statement-breakpoint
CREATE INDEX "voices_consent_idx" ON "voices" USING btree ("consent_record_id");