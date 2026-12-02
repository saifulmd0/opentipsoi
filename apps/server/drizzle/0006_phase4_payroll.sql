CREATE TABLE "employee_salaries" (
	"id" serial PRIMARY KEY NOT NULL,
	"employee_id" integer NOT NULL,
	"effective_from" date NOT NULL,
	"lines" jsonb NOT NULL,
	"gross" numeric(12, 2) NOT NULL,
	"note" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_salaries_unique" UNIQUE("employee_id","effective_from")
);
--> statement-breakpoint
CREATE TABLE "loans" (
	"id" serial PRIMARY KEY NOT NULL,
	"employee_id" integer NOT NULL,
	"kind" text DEFAULT 'advance' NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"instalment" numeric(12, 2) NOT NULL,
	"start_month" text NOT NULL,
	"given_on" date NOT NULL,
	"note" text,
	"closed_at" timestamp with time zone,
	"closed_note" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payroll_extras" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" integer NOT NULL,
	"employee_id" integer NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"note" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payroll_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"month" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"note" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"calculated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finalized_by" text,
	"finalized_at" timestamp with time zone,
	CONSTRAINT "payroll_runs_month_unique" UNIQUE("month")
);
--> statement-breakpoint
CREATE TABLE "payroll_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"currency" text DEFAULT 'BDT' NOT NULL,
	"day_basis" text DEFAULT 'fixed30' NOT NULL,
	"absence_base" text DEFAULT 'basic' NOT NULL,
	"deduct_absence" boolean DEFAULT true NOT NULL,
	"lates_per_day_deduction" integer,
	"overtime_divisor" numeric(8, 2) DEFAULT 208 NOT NULL,
	"overtime_multiplier" numeric(5, 2) DEFAULT 2 NOT NULL,
	"pf_employee_percent" numeric(5, 2) DEFAULT 0 NOT NULL,
	"pf_employer_percent" numeric(5, 2) DEFAULT 0 NOT NULL,
	"round_to" integer DEFAULT 1 NOT NULL,
	"hr_can_see_payroll" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payslips" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" integer NOT NULL,
	"employee_id" integer NOT NULL,
	"data" jsonb NOT NULL,
	"earnings" numeric(12, 2) NOT NULL,
	"deductions" numeric(12, 2) NOT NULL,
	"net" numeric(12, 2) NOT NULL,
	"held" boolean DEFAULT false NOT NULL,
	CONSTRAINT "payslips_run_employee" UNIQUE("run_id","employee_id")
);
--> statement-breakpoint
CREATE TABLE "salary_components" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"kind" text DEFAULT 'earning' NOT NULL,
	"calc" text DEFAULT 'fixed' NOT NULL,
	"default_value" numeric(12, 2) DEFAULT 0 NOT NULL,
	"is_basic" boolean DEFAULT false NOT NULL,
	"prorated" boolean DEFAULT true NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_components_name_unique" UNIQUE("name"),
	CONSTRAINT "salary_components_code_unique" UNIQUE("code")
);
--> statement-breakpoint
ALTER TABLE "employee_salaries" ADD CONSTRAINT "employee_salaries_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_extras" ADD CONSTRAINT "payroll_extras_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_extras" ADD CONSTRAINT "payroll_extras_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loans_emp_idx" ON "loans" USING btree ("employee_id");--> statement-breakpoint
CREATE INDEX "payroll_extras_run_idx" ON "payroll_extras" USING btree ("run_id");--> statement-breakpoint
INSERT INTO "payroll_settings" ("id") VALUES (1) ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- A common Bangladesh salary split: house rent is half of basic, medical, transport and
-- food are fixed. The amounts are only starting values for new salaries.
INSERT INTO "salary_components" ("name","code","kind","calc","default_value","is_basic","prorated","sort_order")
SELECT * FROM (VALUES
  ('Basic salary','BASIC','earning','fixed',0::numeric,true,true,1),
  ('House rent','HRA','earning','percent_of_basic',50,false,true,2),
  ('Medical allowance','MED','earning','fixed',750,false,true,3),
  ('Conveyance','CONV','earning','fixed',450,false,true,4),
  ('Food allowance','FOOD','earning','fixed',1250,false,true,5),
  ('Income tax (TDS)','TAX','deduction','fixed',0,false,false,20)
) AS v("name","code","kind","calc","default_value","is_basic","prorated","sort_order")
WHERE NOT EXISTS (SELECT 1 FROM "salary_components");
