import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { DAY_KEY } from "../../attendance/time.js";
import {
  COMPONENT_CALCS,
  COMPONENT_KINDS,
  DAY_BASES,
  employees,
  employeeSalaries,
  LOAN_KINDS,
  loans,
  PAY_BASES,
  payrollExtras,
  payrollRuns,
  payrollSettings,
  payslips,
  salaryComponents,
} from "../../db/schema.js";
import { roundMoney } from "../../payroll/calc.js";
import { calculateRun, getPayrollSettings, loanList } from "../../payroll/service.js";
import { notify } from "../../notify/service.js";
import { audit, currentUser, HttpError, MANAGERS, notFound, OWNER, requireRole, type AppContext } from "../context.js";
import { companyToday } from "./leave.js";

const idParams = z.object({ id: z.coerce.number().int().positive() });
const day = z.string().regex(DAY_KEY, "Use a date like 2026-12-01.");
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-12.");
const amount = z.number().min(0).max(100_000_000);

const settingsPatch = z
  .object({
    currency: z.string().trim().min(1).max(8),
    dayBasis: z.enum(DAY_BASES),
    absenceBase: z.enum(PAY_BASES),
    deductAbsence: z.boolean(),
    latesPerDayDeduction: z.number().int().min(1).max(31).nullable(),
    overtimeDivisor: z.number().min(1).max(1000),
    overtimeMultiplier: z.number().min(0).max(10),
    pfEmployeePercent: z.number().min(0).max(50),
    pfEmployerPercent: z.number().min(0).max(50),
    roundTo: z.number().int().min(0).max(100),
    hrCanSeePayroll: z.boolean(),
  })
  .partial()
  .strict();

const componentFields = {
  name: z.string().trim().min(1).max(60),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_]{1,12}$/, "Use letters, digits or _ for the code (up to 12)."),
  kind: z.enum(COMPONENT_KINDS),
  calc: z.enum(COMPONENT_CALCS),
  defaultValue: amount,
  prorated: z.boolean(),
  active: z.boolean(),
  sortOrder: z.number().int().min(0).max(1000),
};
const componentCreate = z.object(componentFields).partial().required({ name: true, code: true }).strict();
const componentPatch = z.object(componentFields).partial().strict();

const salaryBody = z
  .object({
    effectiveFrom: day,
    lines: z.array(z.object({ componentId: z.number().int().positive(), amount })).min(1).max(50),
    note: z.string().trim().max(300).optional(),
  })
  .strict();

const loanBody = z
  .object({
    employeeId: z.number().int().positive(),
    kind: z.enum(LOAN_KINDS),
    amount: amount.refine((n) => n > 0, "Enter the amount."),
    instalment: amount.refine((n) => n > 0, "Enter the monthly instalment."),
    givenOn: day,
    startMonth: month,
    note: z.string().trim().max(300).optional(),
  })
  .strict()
  .refine((l) => l.instalment <= l.amount, "The instalment cannot be more than the amount.");

const extraBody = z
  .object({
    employeeIds: z.array(z.number().int().positive()).min(1).max(5000).optional(),
    everyone: z.boolean().optional(),
    name: z.string().trim().min(1).max(60),
    kind: z.enum(COMPONENT_KINDS),
    /** A fixed amount, or a percent of each person's basic or gross (festival bonus). */
    amount: amount.optional(),
    percent: z.number().min(0).max(1000).optional(),
    percentOf: z.enum(PAY_BASES).optional(),
    note: z.string().trim().max(300).optional(),
  })
  .strict()
  .refine((b) => b.everyone || b.employeeIds?.length, "Choose who gets it.")
  .refine((b) => (b.amount !== undefined) !== (b.percent !== undefined), "Enter an amount or a percent.");

/**
 * Payroll is for owners and admins. HR accounts can use it too when the
 * company allows it in the payroll settings.
 */
function payrollAccess(ctx: AppContext) {
  return async (req: FastifyRequest) => {
    if (!req.user) throw new HttpError(401, "Sign in first.", "signed_out");
    if (MANAGERS.includes(req.user.role)) return;
    if (req.user.role === "hr" && (await getPayrollSettings(ctx.db)).hrCanSeePayroll) return;
    throw new HttpError(403, "Your role does not allow payroll.", "forbidden");
  };
}

async function draftRun(ctx: AppContext, id: number) {
  const [run] = await ctx.db.select().from(payrollRuns).where(eq(payrollRuns.id, id));
  if (!run) throw notFound("Payroll month");
  if (run.status !== "draft") throw new HttpError(409, "This month is final. Reopen it to make changes.", "final");
  return run;
}

/** Salary structures, loans and monthly payroll. */
export function registerPayroll(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const access = { preHandler: payrollAccess(ctx) };
  const managers = { preHandler: requireRole(MANAGERS) };

  /* ---------------- Settings and salary components ---------------- */

  app.get("/api/payroll/settings", access, async () => getPayrollSettings(db));

  app.patch("/api/payroll/settings", managers, async (req) => {
    const body = settingsPatch.parse(req.body);
    await getPayrollSettings(db);
    const [row] = await db
      .update(payrollSettings)
      .set({ ...body, updatedAt: new Date() })
      .where(eq(payrollSettings.id, 1))
      .returning();
    await audit(ctx, currentUser(req), "payroll.settings", "payroll_settings", 1, body);
    return row;
  });

  app.get("/api/payroll/components", access, async () => db.select().from(salaryComponents).orderBy(asc(salaryComponents.sortOrder), asc(salaryComponents.id)));

  app.post("/api/payroll/components", managers, async (req) => {
    const body = componentCreate.parse(req.body);
    const [row] = await db.insert(salaryComponents).values(body).returning();
    await audit(ctx, currentUser(req), "salary_component.create", "salary_component", row!.id, body);
    return row;
  });

  app.patch("/api/payroll/components/:id", managers, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = componentPatch.parse(req.body);
    const [existing] = await db.select().from(salaryComponents).where(eq(salaryComponents.id, id));
    if (!existing) throw notFound("Salary component");
    if (existing.isBasic && (body.kind === "deduction" || body.calc === "percent_of_basic" || body.active === false)) {
      throw new HttpError(400, "The basic salary must stay a fixed earning that is in use.");
    }
    const [row] = await db.update(salaryComponents).set(body).where(eq(salaryComponents.id, id)).returning();
    await audit(ctx, currentUser(req), "salary_component.update", "salary_component", id, body);
    return row;
  });

  app.delete("/api/payroll/components/:id", managers, async (req) => {
    const { id } = idParams.parse(req.params);
    const [existing] = await db.select().from(salaryComponents).where(eq(salaryComponents.id, id));
    if (!existing) throw notFound("Salary component");
    if (existing.isBasic) throw new HttpError(400, "The basic salary cannot be deleted.");
    const [used] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(employeeSalaries)
      .where(sql`exists (select 1 from jsonb_array_elements(${employeeSalaries.lines}) l where (l->>'componentId')::int = ${id})`);
    if ((used?.n ?? 0) > 0) throw new HttpError(409, "Salaries use this part. Switch it off instead.", "in_use");
    await db.delete(salaryComponents).where(eq(salaryComponents.id, id));
    await audit(ctx, currentUser(req), "salary_component.delete", "salary_component", id, { name: existing.name });
    return { ok: true };
  });

  /* ---------------- Salaries ---------------- */

  /** Everyone's current salary. */
  app.get("/api/payroll/salaries", access, async () => {
    const today = await companyToday(ctx);
    const rows = await db
      .select({
        id: employees.id,
        code: employees.code,
        nameEn: employees.nameEn,
        status: employees.status,
        paymentMethod: employees.paymentMethod,
      })
      .from(employees)
      .where(eq(employees.status, "active"))
      .orderBy(asc(employees.nameEn));
    const all = await db.select().from(employeeSalaries).orderBy(asc(employeeSalaries.effectiveFrom));
    return rows.map((r) => {
      const mine = all.filter((s) => s.employeeId === r.id);
      const current = [...mine].reverse().find((s) => s.effectiveFrom <= today) ?? null;
      const upcoming = mine.find((s) => s.effectiveFrom > today) ?? null;
      return { ...r, current, upcoming };
    });
  });

  app.get("/api/employees/:id/salary", access, async (req) => {
    const { id } = idParams.parse(req.params);
    return db.select().from(employeeSalaries).where(eq(employeeSalaries.employeeId, id)).orderBy(desc(employeeSalaries.effectiveFrom));
  });

  app.post("/api/employees/:id/salary", access, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = salaryBody.parse(req.body);
    const [emp] = await db.select({ id: employees.id }).from(employees).where(eq(employees.id, id));
    if (!emp) throw notFound("Employee");
    const comps = await db.select().from(salaryComponents).where(inArray(salaryComponents.id, body.lines.map((l) => l.componentId)));
    if (comps.length !== new Set(body.lines.map((l) => l.componentId)).size) throw new HttpError(400, "A salary part no longer exists.");
    const basic = comps.find((c) => c.isBasic);
    if (!basic || !(body.lines.find((l) => l.componentId === basic.id)?.amount ?? 0)) throw new HttpError(400, "Enter the basic salary.");
    const lines = body.lines.filter((l) => l.amount > 0);
    const gross = lines.reduce((s, l) => (comps.find((c) => c.id === l.componentId)?.kind === "earning" ? s + l.amount : s), 0);
    const me = currentUser(req);
    const [row] = await db
      .insert(employeeSalaries)
      .values({ employeeId: id, effectiveFrom: body.effectiveFrom, lines, gross, note: body.note ?? null, createdBy: me.name })
      .onConflictDoUpdate({
        target: [employeeSalaries.employeeId, employeeSalaries.effectiveFrom],
        set: { lines, gross, note: body.note ?? null, createdBy: me.name, createdAt: new Date() },
      })
      .returning();
    await audit(ctx, me, "salary.set", "employee", id, { effectiveFrom: body.effectiveFrom, gross });
    return row;
  });

  app.delete("/api/employees/:id/salary/:salaryId", managers, async (req) => {
    const { id, salaryId } = idParams.extend({ salaryId: z.coerce.number().int().positive() }).parse(req.params);
    const [row] = await db
      .delete(employeeSalaries)
      .where(and(eq(employeeSalaries.id, salaryId), eq(employeeSalaries.employeeId, id)))
      .returning();
    if (!row) throw notFound("Salary");
    await audit(ctx, currentUser(req), "salary.delete", "employee", id, { effectiveFrom: row.effectiveFrom, gross: row.gross });
    return { ok: true };
  });

  /* ---------------- Advances and loans ---------------- */

  app.get("/api/payroll/loans", access, async (req) => {
    const q = z.object({ employeeId: z.coerce.number().int().positive().optional() }).parse(req.query);
    return loanList(db, q.employeeId);
  });

  app.post("/api/payroll/loans", access, async (req) => {
    const body = loanBody.parse(req.body);
    const me = currentUser(req);
    const [row] = await db.insert(loans).values({ ...body, note: body.note ?? null, createdBy: me.name }).returning();
    await audit(ctx, me, "loan.create", "loan", row!.id, body);
    return row;
  });

  app.post("/api/payroll/loans/:id/close", access, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ note: z.string().trim().min(3, "Say why, e.g. paid back in cash.").max(300) }).strict().parse(req.body);
    const [row] = await db.update(loans).set({ closedAt: new Date(), closedNote: body.note }).where(eq(loans.id, id)).returning();
    if (!row) throw notFound("Loan");
    await audit(ctx, currentUser(req), "loan.close", "loan", id, body);
    return row;
  });

  app.delete("/api/payroll/loans/:id", managers, async (req) => {
    const { id } = idParams.parse(req.params);
    const [loan] = (await loanList(db)).filter((l) => l.id === id);
    if (!loan) throw notFound("Loan");
    if (loan.repaid > 0) throw new HttpError(409, "Instalments have been taken from salary already. Close the loan instead.", "in_use");
    await db.delete(loans).where(eq(loans.id, id));
    await audit(ctx, currentUser(req), "loan.delete", "loan", id, { amount: loan.amount });
    return { ok: true };
  });

  /* ---------------- Monthly payroll ---------------- */

  const runSummary = {
    id: payrollRuns.id,
    month: payrollRuns.month,
    status: payrollRuns.status,
    note: payrollRuns.note,
    createdBy: payrollRuns.createdBy,
    createdAt: payrollRuns.createdAt,
    calculatedAt: payrollRuns.calculatedAt,
    finalizedBy: payrollRuns.finalizedBy,
    finalizedAt: payrollRuns.finalizedAt,
    people: sql<number>`(select count(*)::int from ${payslips} where ${payslips.runId} = ${payrollRuns.id} and not ${payslips.held})`,
    net: sql<number>`(select coalesce(sum(${payslips.net}), 0)::float from ${payslips} where ${payslips.runId} = ${payrollRuns.id} and not ${payslips.held})`,
  };

  app.get("/api/payroll/runs", access, async () => db.select(runSummary).from(payrollRuns).orderBy(desc(payrollRuns.month)));

  app.post("/api/payroll/runs", access, async (req) => {
    const body = z.object({ month }).strict().parse(req.body);
    const me = currentUser(req);
    const [run] = await db.insert(payrollRuns).values({ month: body.month, createdBy: me.name }).returning();
    await calculateRun(db, run!.id);
    await audit(ctx, me, "payroll.create", "payroll_run", run!.id, { month: body.month });
    return run;
  });

  app.get("/api/payroll/runs/:id", access, async (req) => {
    const { id } = idParams.parse(req.params);
    const [run] = await db.select(runSummary).from(payrollRuns).where(eq(payrollRuns.id, id));
    if (!run) throw notFound("Payroll month");
    const slips = await db
      .select({ id: payslips.id, employeeId: payslips.employeeId, data: payslips.data, earnings: payslips.earnings, deductions: payslips.deductions, net: payslips.net, held: payslips.held })
      .from(payslips)
      .where(eq(payslips.runId, id));
    slips.sort((a, b) => a.data.employee.nameEn.localeCompare(b.data.employee.nameEn));
    const extras = await db.select().from(payrollExtras).where(eq(payrollExtras.runId, id)).orderBy(asc(payrollExtras.id));
    const settings = await getPayrollSettings(db);
    return { run, payslips: slips, extras, currency: settings.currency };
  });

  app.post("/api/payroll/runs/:id/recalculate", access, async (req) => {
    const { id } = idParams.parse(req.params);
    await draftRun(ctx, id);
    await calculateRun(db, id);
    await audit(ctx, currentUser(req), "payroll.recalculate", "payroll_run", id);
    return { ok: true };
  });

  app.post("/api/payroll/runs/:id/finalize", managers, async (req) => {
    const { id } = idParams.parse(req.params);
    const run = await draftRun(ctx, id);
    const me = currentUser(req);
    // Always lock what the current data says, not an old calculation.
    await calculateRun(db, id);
    await db.update(payrollRuns).set({ status: "final", finalizedBy: me.name, finalizedAt: new Date() }).where(eq(payrollRuns.id, id));
    await audit(ctx, me, "payroll.finalize", "payroll_run", id, { month: run.month });
    void notify(ctx, { type: "payslips_ready", runId: id });
    void ctx.integrations?.emitPayroll("payroll.finalized", id);
    return { ok: true };
  });

  app.post("/api/payroll/runs/:id/reopen", { preHandler: requireRole(OWNER) }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, id));
    if (!run) throw notFound("Payroll month");
    if (run.status !== "final") throw new HttpError(409, "This month is not final.");
    const [later] = await db
      .select({ month: payrollRuns.month })
      .from(payrollRuns)
      .where(and(eq(payrollRuns.status, "final"), sql`${payrollRuns.month} > ${run.month}`))
      .limit(1);
    if (later) throw new HttpError(409, `${later.month} is final too. Reopen the latest month first, so loan balances stay right.`);
    await db.update(payrollRuns).set({ status: "draft", finalizedBy: null, finalizedAt: null }).where(eq(payrollRuns.id, id));
    await audit(ctx, currentUser(req), "payroll.reopen", "payroll_run", id, { month: run.month });
    void ctx.integrations?.emitPayroll("payroll.reopened", id);
    return { ok: true };
  });

  app.delete("/api/payroll/runs/:id", access, async (req) => {
    const { id } = idParams.parse(req.params);
    const run = await draftRun(ctx, id);
    await db.delete(payrollRuns).where(eq(payrollRuns.id, id));
    await audit(ctx, currentUser(req), "payroll.delete", "payroll_run", id, { month: run.month });
    return { ok: true };
  });

  /** Bonuses, arrears and one-off deductions for some or all people in a draft month. */
  app.post("/api/payroll/runs/:id/extras", access, async (req) => {
    const { id } = idParams.parse(req.params);
    await draftRun(ctx, id);
    const body = extraBody.parse(req.body);
    const slips = await db.select({ employeeId: payslips.employeeId, data: payslips.data }).from(payslips).where(eq(payslips.runId, id));
    const targets = body.everyone ? slips : slips.filter((s) => body.employeeIds!.includes(s.employeeId));
    if (!targets.length) throw new HttpError(400, "None of those people are in this month's payroll.");
    const me = currentUser(req);
    const { roundTo } = await getPayrollSettings(db);
    const values = targets
      .map((s) => {
        const base = body.percentOf === "gross" ? s.data.monthlyGross : s.data.basic;
        const value = body.amount ?? (base * (body.percent ?? 0)) / 100;
        const note = body.note ?? (body.percent !== undefined ? `${body.percent}% of ${body.percentOf ?? "basic"}` : null);
        return { runId: id, employeeId: s.employeeId, name: body.name, kind: body.kind, amount: roundMoney(value, roundTo), note, createdBy: me.name };
      })
      .filter((v) => v.amount > 0);
    if (values.length) await db.insert(payrollExtras).values(values);
    await calculateRun(db, id);
    await audit(ctx, me, "payroll.extra", "payroll_run", id, { name: body.name, kind: body.kind, people: values.length, amount: body.amount, percent: body.percent });
    return { added: values.length };
  });

  app.delete("/api/payroll/extras/:id", access, async (req) => {
    const { id } = idParams.parse(req.params);
    const [extra] = await db.select().from(payrollExtras).where(eq(payrollExtras.id, id));
    if (!extra) throw notFound("Addition");
    await draftRun(ctx, extra.runId);
    await db.delete(payrollExtras).where(eq(payrollExtras.id, id));
    await calculateRun(db, extra.runId);
    await audit(ctx, currentUser(req), "payroll.extra_delete", "payroll_run", extra.runId, { name: extra.name, employeeId: extra.employeeId });
    return { ok: true };
  });

  /** Leave someone out of this month's payment (paid separately, or on hold). */
  app.patch("/api/payroll/payslips/:id", access, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ held: z.boolean() }).strict().parse(req.body);
    const [slip] = await db.select().from(payslips).where(eq(payslips.id, id));
    if (!slip) throw notFound("Payslip");
    await draftRun(ctx, slip.runId);
    await db.update(payslips).set({ held: body.held }).where(eq(payslips.id, id));
    await audit(ctx, currentUser(req), body.held ? "payroll.hold" : "payroll.release", "payroll_run", slip.runId, { employeeId: slip.employeeId });
    return { ok: true };
  });

  /** One payslip, with its month. */
  app.get("/api/payroll/payslips/:id", access, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await db
      .select({ slip: payslips, month: payrollRuns.month, status: payrollRuns.status })
      .from(payslips)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.runId))
      .where(eq(payslips.id, id));
    if (!row) throw notFound("Payslip");
    const settings = await getPayrollSettings(db);
    return { ...row.slip, month: row.month, status: row.status, currency: settings.currency };
  });
}
