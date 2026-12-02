CREATE TABLE "notification_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"key" text NOT NULL,
	"channel" text NOT NULL,
	"to" text NOT NULL,
	"subject" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	CONSTRAINT "notification_log_key" UNIQUE("key","channel","to")
);
--> statement-breakpoint
CREATE TABLE "notification_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"email_enabled" boolean DEFAULT false NOT NULL,
	"smtp_host" text,
	"smtp_port" integer DEFAULT 587 NOT NULL,
	"smtp_secure" boolean DEFAULT false NOT NULL,
	"smtp_user" text,
	"smtp_password_enc" text,
	"from_address" text,
	"sms_enabled" boolean DEFAULT false NOT NULL,
	"sms_url_enc" text,
	"sms_method" text DEFAULT 'GET' NOT NULL,
	"leave_alerts" boolean DEFAULT true NOT NULL,
	"payslip_alerts" boolean DEFAULT true NOT NULL,
	"digest_time" text,
	"absent_alert_minutes" integer,
	"device_offline_minutes" integer DEFAULT 30,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "notification_log_at_idx" ON "notification_log" USING btree ("at");--> statement-breakpoint
INSERT INTO "notification_settings" ("id") VALUES (1) ON CONFLICT DO NOTHING;
