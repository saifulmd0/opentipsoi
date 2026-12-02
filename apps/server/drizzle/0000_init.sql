CREATE TABLE "device_admin_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"device_id" integer NOT NULL,
	"device_log_id" bigint,
	"admin_user_id" text,
	"target_user_id" text,
	"action" text NOT NULL,
	"stat" integer,
	"logged_at" timestamp with time zone,
	"raw_time" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_logs_device_log_unique" UNIQUE NULLS NOT DISTINCT("device_id","device_log_id","raw_time")
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"id" serial PRIMARY KEY NOT NULL,
	"serial" text NOT NULL,
	"name" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"terminal_type" text,
	"token_hash" text,
	"comm_password" text,
	"allow_serial_as_token" boolean DEFAULT false NOT NULL,
	"allowed_ips" text,
	"utc_offset_minutes" integer DEFAULT 360 NOT NULL,
	"last_seen_at" timestamp with time zone,
	"last_remote_address" text,
	"last_device_time" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "devices_serial_unique" UNIQUE("serial")
);
--> statement-breakpoint
CREATE TABLE "punch_photos" (
	"punch_id" bigint PRIMARY KEY NOT NULL,
	"data" "bytea" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "punches" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"device_id" integer NOT NULL,
	"device_log_id" bigint,
	"device_user_id" text NOT NULL,
	"punched_at" timestamp with time zone,
	"raw_time" text NOT NULL,
	"verify_mode" text,
	"attend_status" text,
	"raw_attend_status" text,
	"ap_stat" text,
	"job_code" integer,
	"has_photo" boolean DEFAULT false NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "punches_device_log_unique" UNIQUE NULLS NOT DISTINCT("device_id","device_log_id","raw_time")
);
--> statement-breakpoint
ALTER TABLE "device_admin_logs" ADD CONSTRAINT "device_admin_logs_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "punch_photos" ADD CONSTRAINT "punch_photos_punch_id_punches_id_fk" FOREIGN KEY ("punch_id") REFERENCES "public"."punches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "punches" ADD CONSTRAINT "punches_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "punches_user_time_idx" ON "punches" USING btree ("device_user_id","punched_at");--> statement-breakpoint
CREATE INDEX "punches_time_idx" ON "punches" USING btree ("punched_at");