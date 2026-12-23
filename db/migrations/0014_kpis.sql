ALTER TABLE "llm_calls" ADD COLUMN "series_id" uuid;--> statement-breakpoint
ALTER TABLE "translated_lines" ADD COLUMN "edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tts_calls" ADD COLUMN "series_id" uuid;--> statement-breakpoint
CREATE INDEX "llm_calls_series_idx" ON "llm_calls" USING btree ("series_id");--> statement-breakpoint
CREATE INDEX "tts_calls_series_idx" ON "tts_calls" USING btree ("series_id");--> statement-breakpoint
-- KPI views for /admin/kpis (platform staff only; read by the service role, never exposed to clients).
-- Activation: owner's sign-up to the first scored beat map of a real (non-sample) series.
CREATE VIEW public.kpi_activation AS
SELECT w.id AS workspace_id,
       coalesce((SELECT min(u.created_at) FROM members m JOIN auth.users u ON u.id = m.user_id
                 WHERE m.workspace_id = w.id AND m.role = 'owner'), w.created_at) AS signed_up_at,
       (SELECT min((e.scores->>'scored_at')::timestamptz) FROM episodes e JOIN series s ON s.id = e.series_id
         WHERE s.workspace_id = w.id AND s.deleted_at IS NULL AND e.scores ? 'scored_at'
           AND s.id::text <> coalesce(w.settings->'onboarding'->>'sample_series_id', '')) AS first_scored_map_at
FROM workspaces w
WHERE coalesce((w.settings->>'system')::boolean, false) = false;--> statement-breakpoint
-- Approved episodes: was it AI-drafted, how many times was it sent back, AI share of the approved version.
CREATE VIEW public.kpi_episode_quality AS
SELECT e.id AS episode_id, s.workspace_id, s.id AS series_id,
       coalesce((SELECT v.source = 'ai' FROM script_versions v WHERE v.episode_id = e.id ORDER BY v.version_no ASC LIMIT 1), false) AS ai_drafted,
       (SELECT count(*) FROM audit_log a WHERE a.target_type = 'episode' AND a.target_id = e.id::text AND a.action = 'episode.request_changes')::int AS revision_count,
       (SELECT v.ai_share_pct FROM script_versions v WHERE v.id = e.current_version_id) AS ai_share_pct
FROM episodes e JOIN series s ON s.id = e.series_id
WHERE e.status = 'approved' AND s.deleted_at IS NULL;--> statement-breakpoint
CREATE VIEW public.kpi_translation_quality AS
SELECT s.workspace_id, l.target_language,
       count(*) FILTER (WHERE t.status = 'approved')::int AS approved,
       count(*) FILTER (WHERE t.status = 'approved' AND t.edited_at IS NULL)::int AS approved_unedited
FROM translated_lines t JOIN localizations l ON l.id = t.localization_id JOIN series s ON s.id = l.series_id
GROUP BY s.workspace_id, l.target_language;--> statement-breakpoint
-- Credit usage per month (IST) and tier, in credit-ms (weighted; divide by the tier weight for real minutes).
CREATE VIEW public.kpi_usage_monthly AS
SELECT workspace_id, date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata')::date AS month, coalesce(tier, 'dub_ai') AS tier,
       sum(-delta_ms)::bigint AS credit_ms
FROM credit_ledger WHERE reason = 'usage'
GROUP BY 1, 2, 3;--> statement-breakpoint
-- Vendor cost per month: LLM, TTS and media jobs (lip-sync vendor etc.).
CREATE VIEW public.kpi_cost_monthly AS
SELECT workspace_id, month, sum(llm_paise)::bigint AS llm_paise, sum(tts_paise)::bigint AS tts_paise, sum(media_paise)::bigint AS media_paise,
       sum(loc_llm_paise)::bigint AS loc_llm_paise
FROM (
  SELECT workspace_id, date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata')::date AS month, cost_paise AS llm_paise, 0 AS tts_paise, 0 AS media_paise,
         CASE WHEN feature LIKE 'loc.%' THEN cost_paise ELSE 0 END AS loc_llm_paise FROM llm_calls
  UNION ALL
  SELECT workspace_id, date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata')::date, 0, cost_paise, 0, 0 FROM tts_calls WHERE workspace_id IS NOT NULL
  UNION ALL
  SELECT workspace_id, date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata')::date, 0, 0, cost_paise, 0 FROM dub_jobs
  UNION ALL
  SELECT workspace_id, date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata')::date, 0, 0, cost_paise, 0 FROM lipsync_jobs
) c GROUP BY 1, 2;--> statement-breakpoint
CREATE VIEW public.kpi_series_cost AS
SELECT s.id AS series_id, s.workspace_id,
       coalesce((SELECT sum(cost_paise) FROM llm_calls c WHERE c.series_id = s.id), 0)::bigint AS llm_paise,
       coalesce((SELECT sum(cost_paise) FROM tts_calls c WHERE c.series_id = s.id), 0)::bigint AS tts_paise,
       (SELECT count(*) FROM episodes e WHERE e.series_id = s.id)::int AS episodes
FROM series s WHERE s.deleted_at IS NULL;--> statement-breakpoint
-- Revenue (excl. GST) per month: credit packs (orders) vs subscriptions.
CREATE VIEW public.kpi_revenue_monthly AS
SELECT workspace_id, date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata')::date AS month,
       sum(taxable_paise)::bigint AS revenue_paise,
       sum(taxable_paise) FILTER (WHERE razorpay_order_id IS NOT NULL AND razorpay_subscription_id IS NULL)::bigint AS pack_paise,
       sum(taxable_paise) FILTER (WHERE razorpay_subscription_id IS NOT NULL)::bigint AS plan_paise
FROM invoices GROUP BY 1, 2;--> statement-breakpoint
-- AI media outputs and whether each carries a compliance manifest.
CREATE VIEW public.kpi_compliance_exports AS
SELECT j.workspace_id, j.output_asset_id AS asset_id, j.kind, EXISTS (SELECT 1 FROM compliance_manifests m WHERE m.asset_id = j.output_asset_id) AS has_manifest
FROM (SELECT workspace_id, output_asset_id, 'dub' AS kind FROM dub_jobs WHERE output_asset_id IS NOT NULL
      UNION ALL SELECT workspace_id, output_asset_id, 'lipsync' FROM lipsync_jobs WHERE output_asset_id IS NOT NULL) j;--> statement-breakpoint
CREATE VIEW public.kpi_takedown_sla AS
SELECT id, workspace_id, received_at, sla_due_at, actioned_at, status,
       (actioned_at IS NOT NULL AND actioned_at <= sla_due_at) AS sla_met
FROM takedown_requests;--> statement-breakpoint
-- Views run with the owner's rights; keep them away from API roles.
REVOKE ALL ON public.kpi_activation, public.kpi_episode_quality, public.kpi_translation_quality, public.kpi_usage_monthly,
  public.kpi_cost_monthly, public.kpi_series_cost, public.kpi_revenue_monthly, public.kpi_compliance_exports, public.kpi_takedown_sla FROM PUBLIC, anon, authenticated;
