CREATE TABLE "rate_limits" (
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limits_key_window_start_pk" PRIMARY KEY("key","window_start")
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "purge_after" timestamp with time zone;--> statement-breakpoint
-- Server-only counters (no policies).
ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS workspaces_purge_idx ON public.workspaces (purge_after) WHERE deleted_at IS NOT NULL;
--> statement-breakpoint
-- RLS: a workspace scheduled for deletion is invisible to its members too.
CREATE OR REPLACE FUNCTION public.is_member(ws uuid, roles text[] DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ws IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.members m JOIN public.workspaces w ON w.id = m.workspace_id
    WHERE m.workspace_id = ws
      AND w.deleted_at IS NULL
      AND m.user_id = auth.uid()
      AND (roles IS NULL OR m.role::text = ANY (roles))
  );
$$;
