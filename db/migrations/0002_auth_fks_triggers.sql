-- User ids point at Supabase auth.users. Kept out of Drizzle because Supabase owns that schema.
ALTER TABLE "members" ADD CONSTRAINT "members_user_id_fk"
  FOREIGN KEY ("user_id") REFERENCES auth.users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "episodes" ADD CONSTRAINT "episodes_assignee_id_fk"
  FOREIGN KEY ("assignee_id") REFERENCES auth.users(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "script_versions" ADD CONSTRAINT "script_versions_author_id_fk"
  FOREIGN KEY ("author_id") REFERENCES auth.users(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_author_id_fk"
  FOREIGN KEY ("author_id") REFERENCES auth.users(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "localizations" ADD CONSTRAINT "localizations_reviewer_id_fk"
  FOREIGN KEY ("reviewer_id") REFERENCES auth.users(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_created_by_fk"
  FOREIGN KEY ("created_by") REFERENCES auth.users(id) ON DELETE SET NULL;
--> statement-breakpoint
-- Takedown SLA: always received_at + 2 hours (India IT Amendment Rules 2026).
CREATE OR REPLACE FUNCTION public.takedown_set_sla() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.sla_due_at := NEW.received_at + interval '2 hours';
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER takedown_requests_sla
  BEFORE INSERT OR UPDATE OF received_at ON "takedown_requests"
  FOR EACH ROW EXECUTE FUNCTION public.takedown_set_sla();
--> statement-breakpoint
-- updated_at is set by Drizzle on update; this trigger covers raw SQL updates too.
CREATE OR REPLACE FUNCTION public.set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'updated_at' AND tb.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()',
                   t || '_updated_at', t);
  END LOOP;
END
$$;
