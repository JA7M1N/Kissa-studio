ALTER TABLE "style_samples" ADD COLUMN "asset_id" uuid;--> statement-breakpoint
ALTER TABLE "style_samples" ADD CONSTRAINT "style_samples_asset_id_media_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."media_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "style_samples_asset_idx" ON "style_samples" USING btree ("asset_id");