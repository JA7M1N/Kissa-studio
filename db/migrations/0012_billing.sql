CREATE TABLE "credit_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"razorpay_order_id" text NOT NULL,
	"pack_code" text NOT NULL,
	"minutes" integer NOT NULL,
	"amount_paise" integer NOT NULL,
	"status" text DEFAULT 'created' NOT NULL,
	"created_by" uuid,
	CONSTRAINT "credit_orders_razorpay_order_id_unique" UNIQUE("razorpay_order_id")
);
--> statement-breakpoint
CREATE TABLE "credit_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"ref" text NOT NULL,
	"tier" text NOT NULL,
	"ms" bigint NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"committed_ms" bigint,
	CONSTRAINT "credit_reservations_ref_unique" UNIQUE("ref")
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"event" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD COLUMN "ref" text;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD COLUMN "tier" text;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD COLUMN "remaining_ms" bigint;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "number" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "taxable_paise" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "cgst_paise" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "sgst_paise" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "igst_paise" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "place_of_supply" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "customer" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "razorpay_order_id" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "razorpay_subscription_id" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "emailed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "current_period_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "razorpay_plan_id" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "interval" text DEFAULT 'monthly' NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "cancel_at_period_end" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "short_url" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "trial_ends_at" timestamp with time zone DEFAULT now() + interval '14 days';--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "billing" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "credit_orders" ADD CONSTRAINT "credit_orders_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_reservations" ADD CONSTRAINT "credit_reservations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_orders_workspace_idx" ON "credit_orders" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "credit_reservations_workspace_status_idx" ON "credit_reservations" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_ledger_grant_ref_uq" ON "credit_ledger" USING btree ("workspace_id","reason","ref") WHERE "credit_ledger"."reason" IN ('purchase', 'plan_grant') AND "credit_ledger"."ref" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "credit_ledger_lots_idx" ON "credit_ledger" USING btree ("workspace_id","expires_at") WHERE "credit_ledger"."remaining_ms" > 0;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_number_unique" UNIQUE("number");--> statement-breakpoint
ALTER TABLE public.credit_reservations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.credit_orders ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- Server-only (no policies): raw webhook payloads.
ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY credit_reservations_select ON public.credit_reservations FOR SELECT TO authenticated
  USING (public.is_member(workspace_id, ARRAY['owner','admin']));--> statement-breakpoint
CREATE POLICY credit_orders_select ON public.credit_orders FOR SELECT TO authenticated
  USING (public.is_member(workspace_id, ARRAY['owner','admin']));--> statement-breakpoint
-- Sequential invoice numbers (gap-free enough for GST: allocated inside the invoice transaction).
CREATE SEQUENCE IF NOT EXISTS public.invoice_number_seq START 1;
