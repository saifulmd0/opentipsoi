CREATE TABLE "device_users" (
	"device_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"privilege" text DEFAULT 'User' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"card" text,
	"has_password" boolean DEFAULT false NOT NULL,
	"fingers" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"face_enrolled" boolean DEFAULT false NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_users_device_id_user_id_pk" PRIMARY KEY("device_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "device_users" ADD CONSTRAINT "device_users_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;