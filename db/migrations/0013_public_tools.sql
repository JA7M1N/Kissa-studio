CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text,
	"studio" text NOT NULL,
	"role" text NOT NULL,
	"platforms" text[] DEFAULT '{}'::text[] NOT NULL,
	"monthly_series" text NOT NULL,
	"languages" text[] DEFAULT '{}'::text[] NOT NULL,
	"locale" text DEFAULT 'en' NOT NULL,
	"ip_hash" text,
	"notified_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "public_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"tool" text NOT NULL,
	"ip_hash" text NOT NULL,
	"device_id" text NOT NULL,
	"language" text,
	"episode_number" integer,
	"paywall_episode" integer,
	"hook_score" real,
	"cliffhanger_score" real,
	"script_text" text,
	"result" jsonb,
	"purged_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "public_usage_ip_idx" ON "public_usage" USING btree ("tool","ip_hash","created_at");--> statement-breakpoint
CREATE INDEX "public_usage_device_idx" ON "public_usage" USING btree ("tool","device_id","created_at");--> statement-breakpoint
-- Server-only tables (no policies): anonymous tool usage and demo leads.
ALTER TABLE public.public_usage ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
