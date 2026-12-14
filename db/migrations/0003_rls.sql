-- Row Level Security (defence in depth). The app server talks to Postgres as the DB owner
-- (bypasses RLS) and enforces roles in code; these policies protect every path that uses the
-- Supabase anon/authenticated keys (browser client, Realtime, PostgREST).
-- Rules: members of a workspace can SELECT its rows. No INSERT/UPDATE/DELETE policies exist,
-- so writes are only possible through the server (DB owner or service_role).

CREATE OR REPLACE FUNCTION public.is_member(ws uuid, roles text[] DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ws IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.members m
    WHERE m.workspace_id = ws
      AND m.user_id = auth.uid()
      AND (roles IS NULL OR m.role::text = ANY (roles))
  );
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.series_workspace(sid uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT workspace_id FROM public.series WHERE id = sid;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.episode_workspace(eid uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.workspace_id FROM public.episodes e JOIN public.series s ON s.id = e.series_id WHERE e.id = eid;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.localization_workspace(lid uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.workspace_id FROM public.localizations l JOIN public.series s ON s.id = l.series_id WHERE l.id = lid;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.asset_workspace(aid uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT workspace_id FROM public.media_assets WHERE id = aid;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.is_member(uuid, text[]) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.is_member(uuid, text[]), public.series_workspace(uuid),
  public.episode_workspace(uuid), public.localization_workspace(uuid), public.asset_workspace(uuid)
  TO anon, authenticated, service_role;
--> statement-breakpoint
-- Enable RLS on every table in public (job_progress included: no policy = no client access).
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END
$$;
--> statement-breakpoint
GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
--> statement-breakpoint
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
--> statement-breakpoint
-- Workspace-level tables ------------------------------------------------------------
CREATE POLICY workspaces_select ON public.workspaces FOR SELECT TO authenticated
  USING (public.is_member(id));
--> statement-breakpoint
CREATE POLICY members_select ON public.members FOR SELECT TO authenticated
  USING (public.is_member(workspace_id));
--> statement-breakpoint
CREATE POLICY invites_select ON public.invites FOR SELECT TO authenticated
  USING (public.is_member(workspace_id, ARRAY['owner','admin']));
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  -- Any member can read.
  FOREACH t IN ARRAY ARRAY['platform_profiles','series','comments','evaluations','consent_records',
                           'style_samples','media_assets','dub_jobs','lipsync_jobs','credit_ledger'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_member(workspace_id))',
                   t || '_select', t);
  END LOOP;
  -- Owners and admins only (money, usage and audit).
  FOREACH t IN ARRAY ARRAY['llm_calls','subscriptions','invoices','audit_log'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_member(workspace_id, ARRAY[''owner'',''admin'']))',
                   t || '_select', t);
  END LOOP;
  -- Series-scoped tables (no workspace_id column): join through series.
  FOREACH t IN ARRAY ARRAY['bibles','characters','glossary_terms','episodes','localizations','voice_castings'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_member(public.series_workspace(series_id)))',
                   t || '_select', t);
  END LOOP;
END
$$;
--> statement-breakpoint
CREATE POLICY script_versions_select ON public.script_versions FOR SELECT TO authenticated
  USING (public.is_member(public.episode_workspace(episode_id)));
--> statement-breakpoint
CREATE POLICY translated_lines_select ON public.translated_lines FOR SELECT TO authenticated
  USING (public.is_member(public.localization_workspace(localization_id)));
--> statement-breakpoint
CREATE POLICY compliance_manifests_select ON public.compliance_manifests FOR SELECT TO authenticated
  USING (public.is_member(public.asset_workspace(asset_id)));
--> statement-breakpoint
-- Global voice library (workspace_id null) is readable by any signed-in user.
CREATE POLICY voices_select ON public.voices FOR SELECT TO authenticated
  USING (workspace_id IS NULL OR public.is_member(workspace_id));
--> statement-breakpoint
CREATE POLICY takedown_requests_select ON public.takedown_requests FOR SELECT TO authenticated
  USING (public.is_member(workspace_id, ARRAY['owner','admin']));
