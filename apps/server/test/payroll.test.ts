import { describe, expect, it } from "vitest";
import { emptyTotals, type Totals } from "../src/attendance/engine.js";
import { calculatePay, roundMoney, type Component, type PayInput, type PaySettings } from "../src/payroll/calc.js";

const SETTINGS: PaySettings = {
  dayBasis: "fixed30",
  absenceBase: "basic",
  deductAbsence: true,
  latesPerDayDeduction: null,
  overtimeDivisor: 208,
  overtimeMultiplier: 2,
  pfEmployeePercent: 0,
  pfEmployerPercent: 0,
  roundTo: 1,
};

const COMPONENTS: Component[] = [
  { id: 1, name: "Basic salary", code: "BASIC", kind: "earning", isBasic: true, prorated: true, sortOrder: 1 },
  { id: 2, name: "House rent", code: "HRA", kind: "earning", isBasic: false, prorated: true, sortOrder: 2 },
  { id: 3, name: "Medical allowance", code: "MED", kind: "earning", isBasic: false, prorated: true, sortOrder: 3 },
  { id: 9, name: "Income tax (TDS)", code: "TAX", kind: "deduction", isBasic: false, prorated: false, sortOrder: 20 },
];

/** Basic 20,000, house rent 10,000, medical 1,500: gross 31,500. */
const SALARY = [
  { componentId: 1, amount: 20000 },
  { componentId: 2, amount: 10000 },
  { componentId: 3, amount: 1500 },
];

const totals = (t: Partial<Totals> = {}): Totals => ({ ...emptyTotals(), scheduled: 26, present: 26, ...t });

function pay(opts: Partial<PayInput> = {}) {
  return calculatePay({
    month: "2026-11",
    from: "2026-11-01",
    to: "2026-11-30",
    joinedOn: "2025-01-01",
    leftOn: null,
    salaries: [{ effectiveFrom: "2025-01-01", lines: SALARY }],
    components: COMPONENTS,
    totals: totals(),
    settings: SETTINGS,
    loans: [],
    extras: [],
    ...opts,
  });
}

const line = (r: ReturnType<typeof pay>, key: string) => r.lines.find((l) => l.key === key);

describe("payroll", () => {
  it("pays the full salary for a full month", () => {
    const r = pay();
    expect(r).toMatchObject({ earnings: 31500, deductions: 0, net: 31500, monthlyGross: 31500, basic: 20000, warnings: [] });
    expect(r.lines.map((l) => l.key)).toEqual(["BASIC", "HRA", "MED"]);
  });

  it("takes a day's basic off for each absent day and day of unpaid leave", () => {
    const r = pay({ totals: totals({ absent: 2, unpaidLeave: 1 }) });
    // 20,000 / 30 = 666.67 a day.
    expect(line(r, "absence")?.amount).toBe(1333);
    expect(line(r, "unpaid_leave")?.amount).toBe(667);
    expect(r.net).toBe(31500 - 1333 - 667);
    expect(pay({ totals: totals({ absent: 2 }), settings: { ...SETTINGS, deductAbsence: false } }).net).toBe(31500);
    // Gross over the month's working days instead.
    expect(line(pay({ totals: totals({ absent: 1 }), settings: { ...SETTINGS, absenceBase: "gross", dayBasis: "working" } }), "absence")?.amount).toBe(1212);
  });

  it("takes a day off for every few late days when set to", () => {
    expect(line(pay({ totals: totals({ late: 7 }) }), "late")).toBeUndefined();
    const r = pay({ totals: totals({ late: 7 }), settings: { ...SETTINGS, latesPerDayDeduction: 3 } });
    expect(line(r, "late")).toMatchObject({ amount: 1333, detail: expect.stringContaining("2 days") });
  });

  it("pays overtime at twice the hourly basic", () => {
    // 20,000 / 208 × 2 = 192.31 an hour; 10.5 hours.
    expect(line(pay({ totals: totals({ overtimeMinutes: 630 }) }), "overtime")?.amount).toBe(2019);
  });

  it("pays a part month when someone joins or leaves", () => {
    const joined = pay({ joinedOn: "2026-11-16" });
    expect(joined.employedDays).toBe(15);
    expect(line(joined, "BASIC")?.amount).toBe(10000);
    expect(joined.earnings).toBe(15750);
    const left = pay({ leftOn: "2026-11-10" });
    expect(line(left, "HRA")?.amount).toBe(3333);
  });

  it("splits a month with a raise by days", () => {
    const raise = SALARY.map((l) => (l.componentId === 1 ? { ...l, amount: 26000 } : l));
    const r = pay({ salaries: [{ effectiveFrom: "2025-01-01", lines: SALARY }, { effectiveFrom: "2026-11-21", lines: raise }] });
    // 20 days at 20,000 and 10 days at 26,000.
    expect(line(r, "BASIC")?.amount).toBe(22000);
    expect(r.basic).toBe(26000);
  });

  it("takes tax in full, provident fund and loan instalments", () => {
    const r = pay({
      salaries: [{ effectiveFrom: "2025-01-01", lines: [...SALARY, { componentId: 9, amount: 500 }] }],
      settings: { ...SETTINGS, pfEmployeePercent: 10, pfEmployerPercent: 10 },
      joinedOn: "2026-11-16",
      loans: [
        { id: 1, kind: "advance", instalment: 3000, startMonth: "2026-11", remaining: 5000 },
        { id: 2, kind: "loan", instalment: 3000, startMonth: "2026-11", remaining: 1000 },
        { id: 3, kind: "loan", instalment: 3000, startMonth: "2026-12", remaining: 9000 },
      ],
    });
    expect(line(r, "TAX")?.amount).toBe(500);
    expect(line(r, "pf")?.amount).toBe(1000);
    expect(r.employerPf).toBe(1000);
    expect(line(r, "loan:1")).toMatchObject({ amount: 3000, detail: "2,000.00 still owed after this" });
    expect(line(r, "loan:2")).toMatchObject({ amount: 1000, detail: "Last instalment" });
    expect(line(r, "loan:3")).toBeUndefined();
  });

  it("adds bonuses and warns about problems", () => {
    const r = pay({ extras: [{ id: 4, name: "Eid bonus", kind: "earning", amount: 20000, note: "100% of basic" }], totals: totals({ missedPunch: 2 }) });
    expect(line(r, "extra:4")).toMatchObject({ amount: 20000, name: "Eid bonus" });
    expect(r.net).toBe(51500);
    expect(r.warnings[0]).toContain("2 days have a missed punch");
    expect(pay({ salaries: [] })).toMatchObject({ net: 0, warnings: ["No salary set. Add one on the employee's page."] });
    expect(pay({ joinedOn: "2026-12-05" })).toMatchObject({ net: 0, warnings: ["Not employed this month."] });
  });

  it("pays out unused leave to someone leaving", () => {
    const r = pay({ leftOn: "2026-11-15", encash: [{ name: "Earned leave", days: 6.5 }] });
    // 31,500 / 30 = 1,050 a day.
    expect(line(r, "encash:Earned leave")).toMatchObject({ amount: 6825, name: "Earned leave paid out" });
  });

  it("rounds to the company's step", () => {
    expect(roundMoney(666.67, 1)).toBe(667);
    expect(roundMoney(1234, 10)).toBe(1230);
    expect(roundMoney(12.345, 0)).toBe(12.35);
  });
});
