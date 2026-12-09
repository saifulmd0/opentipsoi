ALTER TABLE "attendance_corrections" ADD COLUMN "source" text DEFAULT 'hand' NOT NULL;--> statement-breakpoint
ALTER TABLE "attendance_corrections" ADD COLUMN "latitude" double precision;--> statement-breakpoint
ALTER TABLE "attendance_corrections" ADD COLUMN "longitude" double precision;--> statement-breakpoint
ALTER TABLE "attendance_corrections" ADD COLUMN "accuracy_meters" integer;--> statement-breakpoint
ALTER TABLE "attendance_corrections" ADD COLUMN "ip" text;--> statement-breakpoint
ALTER TABLE "company_settings" ADD COLUMN "portal_punch" text DEFAULT 'approval' NOT NULL;--> statement-breakpoint
ALTER TABLE "company_settings" ADD COLUMN "deduct_time_away" boolean DEFAULT true NOT NULL;