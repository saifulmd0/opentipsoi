import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { addToTotals, emptyTotals } from "../attendance/engine.js";
import { computeAttendance } from "../attendance/service.js";
import { monthRange } from "../attendance/time.js";
import type { Database } from "../db/index.js";
import {
  branches,
  departments,
  designations,
  employees,
  employeeSalaries,
  loans,
  payrollExtras,
  payrollRuns,
  payrollSettings,
  payslips,
  salaryComponents,
  type PayslipData,
} from "../db/schema.js";
import { leaveBalances, toHalfDays } from "../leave/service.js";
import { leaveTypes } from "../db/schema.js";
import { calculatePay, type LoanState } from "./calc.js";

export type PayrollSettings = typeof payrollSettings.$inferSelect;

export async function getPayrollSettings(db: Database): Promise<PayrollSettings> {
  const [row] = await db.select().from(payrollSettings).where(eq(payrollSettings.id, 1));
  if (row) return row;
  const [created] = await db.insert(payrollSettings).values({ id: 1 }).onConflictDoNothing().returning();
  return created ?? (await db.select().from(payrollSettings).where(eq(payrollSettings.id, 1)))[0]!;
}

/** What each loan still owes before `month`: its amount less instalments in earlier final months. */
export async function loanBalances(db: Database, employeeIds: number[], beforeMonth?: string) {
  if (!employeeIds.length) return new Map<number, { loan: typeof loans.$inferSelect; repaid: number; remaining: number }>();
  const rows = await db.select().from(loans).where(inArray(loans.employeeId, employeeIds));
  const slips = await db
    .select({ data: payslips.data, held: payslips.held })
    .from(payslips)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.runId))
    .where(and(inArray(payslips.employeeId, employeeIds), eq(payrollRuns.status, "final"), beforeMonth ? lt(payrollRuns.month, beforeMonth) : undefined));
  const repaid = new Map<number, number>();
  for (const s of slips) {
    if (s.held) continue;
    for (const l of s.data.lines) if (l.loanId) repaid.set(l.loanId, (repaid.get(l.loanId) ?? 0) + l.amount);
  }
  return new Map(
    rows.map((loan) => {
      const paid = repaid.get(loan.id) ?? 0;
      return [loan.id, { loan, repaid: paid, remaining: loan.closedAt ? 0 : Math.max(0, loan.amount - paid) }];
    }),
  );
}

/** Work out every payslip of a draft month again. Hand-added extras and "held" marks are kept. */
export async function calculateRun(db: Database, runId: number): Promise<void> {
  const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, runId));
  if (!run) throw new Error("Payroll month not found.");
  if (run.status !== "draft") throw new Error("This month is final. Reopen it to make changes.");
  const { from, to } = monthRange(run.month);
  const settings = await getPayrollSettings(db);
  const attendance = await computeAttendance(db, { from, to });
  const people = attendance.employees;
  const ids = people.map((p) => p.id);

  const components = await db.select().from(salaryComponents).orderBy(asc(salaryComponents.sortOrder));
  const salaries = ids.length ? await db.select().from(employeeSalaries).where(inArray(employeeSalaries.employeeId, ids)) : [];
  const extras = await db.select().from(payrollExtras).where(eq(payrollExtras.runId, runId));
  const owed = await loanBalances(db, ids, run.month);
  const details = ids.length
    ? await db
        .select({
          id: employees.id,
          code: employees.code,
          nameEn: employees.nameEn,
          nameBn: employees.nameBn,
          joinedOn: employees.joinedOn,
          leftOn: employees.leftOn,
          designation: designations.name,
          department: departments.name,
          branch: branches.name,
          paymentMethod: employees.paymentMethod,
          bankName: employees.bankName,
          bankBranch: employees.bankBranch,
          bankAccountName: employees.bankAccountName,
          bankAccountNo: employees.bankAccountNo,
          bankRoutingNo: employees.bankRoutingNo,
          walletProvider: employees.walletProvider,
          walletNumber: employees.walletNumber,
        })
        .from(employees)
        .leftJoin(designations, eq(designations.id, employees.designationId))
        .leftJoin(departments, eq(departments.id, employees.departmentId))
        .leftJoin(branches, eq(branches.id, employees.branchId))
        .where(inArray(employees.id, ids))
    : [];
  const held = new Map((await db.select({ employeeId: payslips.employeeId, held: payslips.held }).from(payslips).where(eq(payslips.runId, runId))).map((p) => [p.employeeId, p.held]));

  // People leaving this month: their unused leave of types that are paid out.
  const encashTypes = await db.select().from(leaveTypes).where(eq(leaveTypes.encashable, true));
  const encashBy = new Map<number, { name: string; days: number }[]>();
  for (const p of details.filter((d) => d.leftOn && d.leftOn >= from && d.leftOn <= to)) {
    if (!encashTypes.length) break;
    const year = Number(p.leftOn!.slice(0, 4));
    const balances = (await leaveBalances(db, [{ id: p.id, joinedOn: p.joinedOn, leftOn: p.leftOn, gender: null }], year, p.leftOn!, { types: encashTypes })).get(p.id) ?? [];
    encashBy.set(
      p.id,
      balances
        .filter((b) => b.available !== null && b.available > 0)
        .map((b) => ({ name: encashTypes.find((t) => t.id === b.leaveTypeId)!.name, days: toHalfDays(b.available!) })),
    );
  }

  const rows = details.map((p) => {
    const days = attendance.days.get(p.id) ?? [];
    const totals = days.reduce(addToTotals, emptyTotals());
    const myLoans: LoanState[] = [...owed.values()]
      .filter((o) => o.loan.employeeId === p.id && !o.loan.closedAt)
      .sort((a, b) => a.loan.id - b.loan.id)
      .map((o) => ({ id: o.loan.id, kind: o.loan.kind, instalment: o.loan.instalment, startMonth: o.loan.startMonth, remaining: o.remaining }));
    const result = calculatePay({
      month: run.month,
      from,
      to,
      joinedOn: p.joinedOn,
      leftOn: p.leftOn,
      salaries: salaries.filter((s) => s.employeeId === p.id && s.effectiveFrom <= to),
      components,
      totals,
      settings,
      loans: myLoans,
      extras: extras.filter((e) => e.employeeId === p.id),
      encash: encashBy.get(p.id),
    });
    const data: PayslipData = {
      employee: { code: p.code, nameEn: p.nameEn, nameBn: p.nameBn, designation: p.designation, department: p.department, branch: p.branch, joinedOn: p.joinedOn },
      payment: {
        method: p.paymentMethod,
        bankName: p.bankName,
        bankBranch: p.bankBranch,
        accountName: p.bankAccountName,
        accountNo: p.bankAccountNo,
        routingNo: p.bankRoutingNo,
        walletProvider: p.walletProvider,
        walletNumber: p.walletNumber,
      },
      days: {
        inMonth: result.daysInMonth,
        employed: result.employedDays,
        scheduled: totals.scheduled,
        present: totals.present,
        absent: totals.absent,
        paidLeave: totals.paidLeave,
        unpaidLeave: totals.unpaidLeave,
        late: totals.late,
        holidays: totals.holiday,
        off: totals.off,
      },
      overtimeMinutes: totals.overtimeMinutes,
      monthlyGross: result.monthlyGross,
      basic: result.basic,
      lines: result.lines,
      employerPf: result.employerPf,
      warnings: result.warnings,
    };
    return { runId, employeeId: p.id, data, earnings: result.earnings, deductions: result.deductions, net: result.net, held: held.get(p.id) ?? false };
  });

  await db.transaction(async (tx) => {
    await tx.delete(payslips).where(eq(payslips.runId, runId));
    if (rows.length) await tx.insert(payslips).values(rows);
    await tx.update(payrollRuns).set({ calculatedAt: new Date() }).where(eq(payrollRuns.id, runId));
  });
}

/** Loans with what is still owed (for lists). */
export async function loanList(db: Database, employeeId?: number) {
  const rows = await db
    .select({ id: loans.id, employeeId: loans.employeeId, name: employees.nameEn, code: employees.code })
    .from(loans)
    .innerJoin(employees, eq(employees.id, loans.employeeId))
    .where(employeeId ? eq(loans.employeeId, employeeId) : undefined);
  const owed = await loanBalances(db, [...new Set(rows.map((r) => r.employeeId))]);
  return rows
    .map((r) => {
      const o = owed.get(r.id)!;
      return { ...o.loan, employeeName: r.name, employeeCode: r.code, repaid: o.repaid, remaining: o.remaining };
    })
    .sort((a, b) => b.givenOn.localeCompare(a.givenOn) || b.id - a.id);
}

