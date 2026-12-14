ALTER TABLE "series" ADD COLUMN "concept" text;--> statement-breakpoint
ALTER TABLE "series" ADD COLUMN "content_rules" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "series" ADD COLUMN "adapt_from" text;