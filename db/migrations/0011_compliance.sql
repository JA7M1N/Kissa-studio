ALTER TABLE "compliance_manifests" ADD COLUMN "provenance" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "takedown_requests" ADD COLUMN "asset_ref" text;--> statement-breakpoint
ALTER TABLE "takedown_requests" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "takedown_requests" ADD COLUMN "declaration" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "takedown_requests" ADD COLUMN "source" text DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "takedown_requests" ADD COLUMN "decision_reason" text;--> statement-breakpoint
ALTER TABLE "takedown_requests" ADD COLUMN "actioned_by" uuid;--> statement-breakpoint
ALTER TABLE "takedown_requests" ADD COLUMN "alerted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "takedown_requests" ADD COLUMN "escalated_at" timestamp with time zone;