CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "review_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"series_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"episode_ids" uuid[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_by" uuid
);
--> statement-breakpoint
ALTER TABLE "episodes" ADD COLUMN "edit_lock_user" uuid;--> statement-breakpoint
ALTER TABLE "episodes" ADD COLUMN "edit_lock_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_links" ADD CONSTRAINT "review_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_links" ADD CONSTRAINT "review_links_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("user_id","read_at","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "review_links_token_uq" ON "review_links" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "review_links_series_idx" ON "review_links" USING btree ("series_id");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fk"
  FOREIGN KEY ("user_id") REFERENCES auth.users(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "review_links" ADD CONSTRAINT "review_links_created_by_fk"
  FOREIGN KEY ("created_by") REFERENCES auth.users(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "episodes" ADD CONSTRAINT "episodes_edit_lock_user_fk"
  FOREIGN KEY ("edit_lock_user") REFERENCES auth.users(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE TRIGGER notifications_updated_at BEFORE UPDATE ON public.notifications FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE TRIGGER review_links_updated_at BEFORE UPDATE ON public.review_links FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.review_links ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT ON public.notifications, public.review_links TO authenticated;--> statement-breakpoint
GRANT ALL ON public.notifications, public.review_links TO service_role;--> statement-breakpoint
-- A user reads only their own notifications (Realtime uses this too).
CREATE POLICY notifications_select ON public.notifications FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND public.is_member(workspace_id));--> statement-breakpoint
-- Review links are managed by senior roles; guests reach them only through the server.
CREATE POLICY review_links_select ON public.review_links FOR SELECT TO authenticated
  USING (public.is_member(workspace_id, ARRAY['owner','admin','head_writer']));
