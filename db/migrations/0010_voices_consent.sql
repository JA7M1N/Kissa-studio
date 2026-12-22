CREATE TABLE "tts_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid,
	"user_id" uuid,
	"provider" "voice_provider" NOT NULL,
	"model" text NOT NULL,
	"voice_id" text,
	"purpose" text DEFAULT 'tts' NOT NULL,
	"chars" integer DEFAULT 0 NOT NULL,
	"cost_paise" integer DEFAULT 0 NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"status" "llm_call_status" NOT NULL,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "characters" ADD COLUMN "voice_profile" jsonb;--> statement-breakpoint
ALTER TABLE "voices" ADD COLUMN "sample_key" text;--> statement-breakpoint
ALTER TABLE "tts_calls" ADD CONSTRAINT "tts_calls_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tts_calls_workspace_created_idx" ON "tts_calls" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "voices_global_vendor_uq" ON "voices" USING btree ("provider","provider_voice_id","language") WHERE "voices"."workspace_id" IS NULL;--> statement-breakpoint
ALTER TABLE public.tts_calls ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tts_calls_select ON public.tts_calls FOR SELECT TO authenticated
  USING (workspace_id IS NOT NULL AND public.is_member(workspace_id, ARRAY['owner','admin']));--> statement-breakpoint
-- A cloned voice needs a valid voice consent (same workspace, use 'clone_voice', language in
-- scope, not revoked or expired) whenever it is created or re-activated.
CREATE OR REPLACE FUNCTION public.voices_clone_consent_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  IF NEW.is_cloned AND NEW.active THEN
    SELECT EXISTS (
      SELECT 1 FROM public.consent_records c
      WHERE c.id = NEW.consent_record_id
        AND c.type = 'voice'
        AND c.workspace_id IS NOT DISTINCT FROM NEW.workspace_id
        AND c.revoked_at IS NULL
        AND (c.expires_at IS NULL OR c.expires_at > now())
        AND coalesce(c.scope->'uses', '[]'::jsonb) ? 'clone_voice'
        AND (jsonb_array_length(coalesce(c.scope->'languages', '[]'::jsonb)) = 0
             OR c.scope->'languages' ? NEW.language)
    ) INTO ok;
    IF NOT ok THEN
      RAISE EXCEPTION 'cloned voice requires a valid voice consent record' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER voices_clone_consent BEFORE INSERT OR UPDATE OF is_cloned, consent_record_id, active, language
  ON public.voices FOR EACH ROW EXECUTE FUNCTION public.voices_clone_consent_check();
