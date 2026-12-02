CREATE TABLE "update_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"auto_install" boolean DEFAULT false NOT NULL,
	"install_hour" integer DEFAULT 3 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
