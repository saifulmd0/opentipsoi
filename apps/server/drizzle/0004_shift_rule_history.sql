CREATE TABLE "shift_rule_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"shift_id" integer NOT NULL,
	"until" date NOT NULL,
	"rules" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shift_rule_history_unique" UNIQUE("shift_id","until")
);
--> statement-breakpoint
ALTER TABLE "shift_rule_history" ADD CONSTRAINT "shift_rule_history_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE cascade ON UPDATE no action;