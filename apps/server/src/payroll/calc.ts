/**
 * One person's pay for one month. Pure: everything comes in as arguments.
 *
 * Earnings are the salary in force each day of the month, pro-rated by calendar
 * days for part months (joining, leaving, a raise mid-month). Then, by the
 * company's settings: absence and unpaid leave cost a day's pay each, every few
 * late days cost a day's pay, overtime is paid per hour, provident fund is taken,
 * and loan instalments come off. Every amount is rounded the same way.
 */

import type { Totals } from "../attendance/engine.js";
import { addDays } from "../attendance/time.js";
import type { PayslipLine, SalaryLine } from "../db/schema.js";

export interface PaySettings {
  dayBasis: "fixed30" | "calendar" | "working";
  absenceBase: "basic" | "gross";
  deductAbsence: boolean;
  latesPerDayDeduction: number | null;
  overtimeDivisor: number;
  overtimeMultiplier: number;
  pfEmployeePercent: number;
  pfEmployerPercent: number;
  roundTo: number;
}

export interface Component {
  id: number;
  name: string;
  code: string;
  kind: "earning" | "deduction";
  isBasic: boolean;
  prorated: boolean;
  sortOrder: number;
}

export interface SalarySegment {
  effectiveFrom: string;
  lines: SalaryLine[];
}

export interface LoanState {
  id: number;
  kind: "advance" | "loan";
  instalment: number;
  startMonth: string;
  /** Still owed before this month. */
  remaining: number;
}

export interface Extra {
  id: number;
  name: string;
  kind: "earning" | "deduction";
  amount: number;
  note: string | null;
}

export interface PayInput {
  month: string;
  from: string;
  to: string;
  joinedOn: string | null;
  leftOn: string | null;
  /** Every salary row of the person, any order. */
  salaries: SalarySegment[];
  components: Component[];
  totals: Totals;
  settings: PaySettings;
  loans: LoanState[];
  extras: Extra[];
  /** Unused leave paid out to someone leaving this month. */
  encash?: { name: string; days: number }[];
}

export interface PayResult {
  lines: PayslipLine[];
  earnings: number;
  deductions: number;
  net: number;
  employerPf: number;
  monthlyGross: number;
  basic: number;
  employedDays: number;
  daysInMonth: number;
  warnings: string[];
}

const daysInclusive = (from: string, to: string) =>
  to < from ? 0 : Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

export function roundMoney(n: number, step: number): number {
  const s = step > 0 ? step : 0.01;
  return Math.round(n / s + 1e-9) * s;
}

const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function calculatePay(input: PayInput): PayResult {
  const { settings, components, totals } = input;
  const round = (n: number) => roundMoney(n, settings.roundTo);
  const warnings: string[] = [];
  const daysInMonth = daysInclusive(input.from, input.to);
  const start = input.joinedOn && input.joinedOn > input.from ? input.joinedOn : input.from;
  const end = input.leftOn && input.leftOn < input.to ? input.leftOn : input.to;
  const employedDays = daysInclusive(start, end);
  const byId = new Map(components.map((c) => [c.id, c]));
  const basicComponent = components.find((c) => c.isBasic);

  const sorted = [...input.salaries].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  // Salary rows that cover some employed day of the month, with the days each covers.
  const segments: { lines: SalaryLine[]; days: number }[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const segFrom = sorted[i]!.effectiveFrom > start ? sorted[i]!.effectiveFrom : start;
    const next = sorted[i + 1];
    const segTo = next && addDays(next.effectiveFrom, -1) < end ? addDays(next.effectiveFrom, -1) : end;
    const days = daysInclusive(segFrom, segTo);
    if (days > 0) segments.push({ lines: sorted[i]!.lines, days });
  }
  const unpaidDays = employedDays - segments.reduce((s, g) => s + g.days, 0);

  const result: PayResult = {
    lines: [],
    earnings: 0,
    deductions: 0,
    net: 0,
    employerPf: 0,
    monthlyGross: 0,
    basic: 0,
    employedDays,
    daysInMonth,
    warnings,
  };
  if (employedDays <= 0) {
    warnings.push("Not employed this month.");
    return result;
  }
  if (!segments.length) {
    warnings.push("No salary set. Add one on the employee's page.");
    return result;
  }
  if (unpaidDays > 0) warnings.push(`No salary set for ${unpaidDays} day${unpaidDays === 1 ? "" : "s"} at the start of the month.`);

  // The salary in force at the end of the month sets day rates and fixed amounts.
  const current = segments[segments.length - 1]!.lines;
  const amountOf = (lines: SalaryLine[], id: number) => lines.find((l) => l.componentId === id)?.amount ?? 0;
  result.basic = basicComponent ? amountOf(current, basicComponent.id) : 0;
  result.monthlyGross = current.reduce((s, l) => (byId.get(l.componentId)?.kind === "earning" ? s + l.amount : s), 0);
  if (!basicComponent || result.basic <= 0) warnings.push("The salary has no basic amount, so overtime and day rates are zero.");

  const lines: PayslipLine[] = [];
  const part = employedDays < daysInMonth || segments.length > 1;
  const componentIds = [...new Set(segments.flatMap((g) => g.lines.map((l) => l.componentId)))];
  let proratedBasic = 0;
  for (const id of componentIds) {
    const c = byId.get(id);
    if (!c) continue;
    let amount: number;
    if (c.prorated) amount = segments.reduce((s, g) => s + (amountOf(g.lines, id) * g.days) / daysInMonth, 0);
    else amount = amountOf(current, id);
    if (c.isBasic) proratedBasic = amount;
    if (!amount) continue;
    lines.push({
      key: c.code,
      name: c.name,
      kind: c.kind,
      amount: round(amount),
      detail: c.prorated && part ? `${segments.reduce((s, g) => s + g.days, 0)} of ${daysInMonth} days` : undefined,
    });
  }
  lines.sort((a, b) => (components.find((c) => c.code === a.key)?.sortOrder ?? 0) - (components.find((c) => c.code === b.key)?.sortOrder ?? 0));

  // One day's pay, used for absence and lateness.
  const base = settings.absenceBase === "basic" ? result.basic : result.monthlyGross;
  const divisor = settings.dayBasis === "fixed30" ? 30 : settings.dayBasis === "calendar" ? daysInMonth : Math.max(1, totals.scheduled);
  const dayRate = base / divisor;
  const baseName = settings.absenceBase === "basic" ? "basic" : "gross";

  const overtimeHours = totals.overtimeMinutes / 60;
  if (overtimeHours > 0 && result.basic > 0) {
    const rate = (result.basic / settings.overtimeDivisor) * settings.overtimeMultiplier;
    lines.push({
      key: "overtime",
      name: "Overtime",
      kind: "earning",
      amount: round(overtimeHours * rate),
      detail: `${formatHours(totals.overtimeMinutes)} × ${money(rate)}`,
    });
  }

  // Leaving: unused leave of types that are paid out, at a day of gross pay (÷ 30).
  for (const e of input.encash ?? []) {
    if (e.days <= 0 || result.monthlyGross <= 0) continue;
    const rate = result.monthlyGross / 30;
    lines.push({
      key: `encash:${e.name}`,
      name: `${e.name} paid out`,
      kind: "earning",
      amount: round(e.days * rate),
      detail: `${e.days} day${e.days === 1 ? "" : "s"} × ${money(rate)} (gross ÷ 30)`,
    });
  }

  if (settings.deductAbsence) {
    if (totals.absent > 0) {
      lines.push({
        key: "absence",
        name: "Absence",
        kind: "deduction",
        amount: round(totals.absent * dayRate),
        detail: `${totals.absent} day${totals.absent === 1 ? "" : "s"} × ${money(dayRate)} (${baseName} ÷ ${divisor})`,
      });
    }
    if (totals.unpaidLeave > 0) {
      lines.push({
        key: "unpaid_leave",
        name: "Unpaid leave",
        kind: "deduction",
        amount: round(totals.unpaidLeave * dayRate),
        detail: `${totals.unpaidLeave} day${totals.unpaidLeave === 1 ? "" : "s"} × ${money(dayRate)}`,
      });
    }
  }

  if (settings.latesPerDayDeduction && totals.late >= settings.latesPerDayDeduction) {
    const days = Math.floor(totals.late / settings.latesPerDayDeduction);
    lines.push({
      key: "late",
      name: "Late arrival",
      kind: "deduction",
      amount: round(days * dayRate),
      detail: `${totals.late} late days: ${days} day${days === 1 ? "" : "s"} × ${money(dayRate)}`,
    });
  }

  if (settings.pfEmployeePercent > 0 && proratedBasic > 0) {
    lines.push({
      key: "pf",
      name: "Provident fund",
      kind: "deduction",
      amount: round((proratedBasic * settings.pfEmployeePercent) / 100),
      detail: `${settings.pfEmployeePercent}% of basic`,
    });
  }
  result.employerPf = settings.pfEmployerPercent > 0 ? round((proratedBasic * settings.pfEmployerPercent) / 100) : 0;

  for (const loan of input.loans) {
    if (loan.startMonth > input.month || loan.remaining <= 0) continue;
    const amount = round(Math.min(loan.instalment, loan.remaining));
    if (amount <= 0) continue;
    const left = loan.remaining - amount;
    lines.push({
      key: `loan:${loan.id}`,
      name: loan.kind === "advance" ? "Salary advance" : "Loan instalment",
      kind: "deduction",
      amount,
      detail: left > 0 ? `${money(left)} still owed after this` : "Last instalment",
      loanId: loan.id,
    });
  }

  for (const extra of input.extras) {
    lines.push({ key: `extra:${extra.id}`, name: extra.name, kind: extra.kind, amount: round(extra.amount), detail: extra.note ?? undefined, extraId: extra.id });
  }

  result.lines = lines;
  result.earnings = round(lines.filter((l) => l.kind === "earning").reduce((s, l) => s + l.amount, 0));
  result.deductions = round(lines.filter((l) => l.kind === "deduction").reduce((s, l) => s + l.amount, 0));
  result.net = round(result.earnings - result.deductions);
  if (result.net < 0) warnings.push("Deductions are more than the pay. Check the loan instalments and deductions.");
  if (totals.missedPunch > 0) warnings.push(`${totals.missedPunch} day${totals.missedPunch === 1 ? " has" : "s have"} a missed punch. Check them before making the month final.`);
  return result;
}

function formatHours(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h ${String(m).padStart(2, "0")}m` : `${h}h`;
}
