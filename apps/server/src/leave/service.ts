/**
 * Leave balances and leave-day counting.
 *
 * A balance for one year is: what built up that year (accrual) + what was
 * carried over from last year + opening balances and corrections, minus approved
 * leave. Leave is counted in the year it starts.
 */

import { and, asc, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { computeAttendance } from "../attendance/service.js";
import { addDays, daysBetween } from "../attendance/time.js";
import type { Database } from "../db/index.js";
import { employees, leaveAdjustments, leaveRequests, leaveTypes } from "../db/schema.js";

export type LeaveType = typeof leaveTypes.$inferSelect;
export type LeaveRequest = typeof leaveRequests.$inferSelect;

export interface Balance {
  leaveTypeId: number;
  year: number;
  /** Built up this year so far. */
  accrued: number;
  carriedIn: number;
  adjustments: number;
  /** accrued + carriedIn + adjustments. */
  entitlement: number;
  used: number;
  /** Asked for, not decided yet. */
  pending: number;
  /** entitlement - used, capped at the type's maximum balance. Null when the type has no allowance. */
  available: number | null;
  /** Can be taken from this date (service requirement). Null = any time. */
  eligibleFrom: string | null;
}

/** Rounded down to a half day. */
export const toHalfDays = (n: number) => Math.floor(n * 2 + 1e-9) / 2;
const round2 = (n: number) => Math.round(n * 100) / 100;
const yearStart = (y: number) => `${y}-01-01`;
const yearEnd = (y: number) => `${y}-12-31`;
const later = (a: string, b: string) => (a > b ? a : b);
const earlier = (a: string, b: string) => (a < b ? a : b);

function daysInclusive(from: string, to: string): number {
  if (to < from) return 0;
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** Whole months from `from` to the day after `to`: 2026-01-15 → 2026-03-14 is 2 months. */
export function wholeMonths(from: string, to: string): number {
  if (to < from) return 0;
  const end = addDays(to, 1);
  const [y1, m1, d1] = from.split("-").map(Number) as [number, number, number];
  const [y2, m2, d2] = end.split("-").map(Number) as [number, number, number];
  return Math.max(0, (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0));
}

export interface PersonDates {
  id: number;
  joinedOn: string | null;
  leftOn: string | null;
  gender: string | null;
}

export function eligibleFrom(type: LeaveType, person: PersonDates): string | null {
  if (!type.eligibleAfterDays || !person.joinedOn) return null;
  return addDays(person.joinedOn, type.eligibleAfterDays);
}

/**
 * What a type builds up in a year by `asOf` (for yearly leave, the whole year's
 * part is given at once). `workedDays` is only needed for per_worked_days types.
 */
export function accrual(type: LeaveType, person: PersonDates, year: number, asOf: string, workedDays = 0): number {
  const from = later(yearStart(year), person.joinedOn ?? yearStart(year));
  const to = earlier(yearEnd(year), person.leftOn ?? yearEnd(year));
  if (to < from) return 0;
  switch (type.accrual) {
    case "yearly": {
      const share = daysInclusive(from, to) / daysInclusive(yearStart(year), yearEnd(year));
      return toHalfDays(type.daysPerYear * share);
    }
    case "monthly":
      return round2((type.daysPerYear / 12) * wholeMonths(from, earlier(to, asOf)));
    case "per_worked_days":
      return type.workedDaysPerDay ? round2(workedDays / type.workedDaysPerDay) : 0;
    default:
      return 0;
  }
}

/** Days present (working days and worked days off) per person in a period. */
async function workedDaysBy(db: Database, ids: number[], from: string, to: string): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!ids.length || to < from) return out;
  const result = await computeAttendance(db, { from, to, employeeIds: ids });
  for (const [id, days] of result.days) {
    out.set(id, days.filter((d) => d.in && (d.status === "present" || d.status === "late" || d.status === "half_day" || d.status === "worked_off")).length);
  }
  return out;
}

/**
 * Balances for these people in `year`, counting accrual up to `asOf`
 * (today for the current year). Carry-over is worked out year by year.
 */
export async function leaveBalances(
  db: Database,
  people: PersonDates[],
  year: number,
  asOf: string,
  options: { types?: LeaveType[] } = {},
): Promise<Map<number, Balance[]>> {
  const types = options.types ?? (await db.select().from(leaveTypes).where(eq(leaveTypes.active, true)).orderBy(asc(leaveTypes.sortOrder), asc(leaveTypes.id)));
  const out = new Map<number, Balance[]>();
  if (!people.length) return out;
  const ids = people.map((p) => p.id);

  // Carry-over needs earlier years, back to when leave was first set up here.
  const firstYear = Math.min(year, ...types.map((t) => t.createdAt.getUTCFullYear()));
  const startYear = Math.max(firstYear, year - 10);

  const adjustments = await db
    .select()
    .from(leaveAdjustments)
    .where(and(inArray(leaveAdjustments.employeeId, ids), gte(leaveAdjustments.year, startYear), lte(leaveAdjustments.year, year)));
  const requests = await db
    .select()
    .from(leaveRequests)
    .where(
      and(
        inArray(leaveRequests.employeeId, ids),
        inArray(leaveRequests.status, ["pending", "approved"]),
        gte(leaveRequests.fromDate, yearStart(startYear)),
        lte(leaveRequests.fromDate, yearEnd(year)),
      ),
    );

  const needsWork = types.some((t) => t.accrual === "per_worked_days");
  const worked = new Map<number, Map<number, number>>();
  for (let y = startYear; y <= year; y++) {
    if (!needsWork) break;
    const from = yearStart(y);
    const to = earlier(yearEnd(y), asOf);
    // Years before the earliest joining date have nothing to count.
    const active = people.filter((p) => !p.joinedOn || p.joinedOn <= to).map((p) => p.id);
    worked.set(y, await workedDaysBy(db, active, from, to));
  }

  for (const person of people) {
    const list: Balance[] = [];
    for (const type of types) {
      // Leave for one gender only (maternity) is not listed for anyone else, or before gender is set.
      if (type.gender && type.gender !== person.gender) continue;
      let carried = 0;
      let balance: Balance | null = null;
      for (let y = startYear; y <= year; y++) {
        const yAsOf = y === year ? asOf : yearEnd(y);
        const accrued = type.createdAt.getUTCFullYear() > y ? 0 : accrual(type, person, y, yAsOf, worked.get(y)?.get(person.id) ?? 0);
        const adj = adjustments.filter((a) => a.employeeId === person.id && a.leaveTypeId === type.id && a.year === y).reduce((s, a) => s + a.days, 0);
        const mine = requests.filter((r) => r.employeeId === person.id && r.leaveTypeId === type.id && r.fromDate.startsWith(`${y}-`));
        const used = mine.filter((r) => r.status === "approved").reduce((s, r) => s + r.days, 0);
        const pending = mine.filter((r) => r.status === "pending").reduce((s, r) => s + r.days, 0);
        const entitlement = round2(accrued + carried + adj);
        let available: number | null = type.accrual === "none" && entitlement === 0 ? null : round2(entitlement - used);
        if (available !== null && type.maxBalance !== null) available = Math.min(available, type.maxBalance);
        balance = {
          leaveTypeId: type.id,
          year: y,
          accrued,
          carriedIn: carried,
          adjustments: adj,
          entitlement,
          used,
          pending,
          available,
          eligibleFrom: eligibleFrom(type, person),
        };
        carried = type.carryForwardMax > 0 && available !== null ? Math.min(type.carryForwardMax, Math.max(0, toHalfDays(available))) : 0;
      }
      if (balance) list.push(balance);
    }
    out.set(person.id, list);
  }
  return out;
}

/**
 * How many leave days a request takes: working days in the range (every
 * employed day for types that count days off), or half a day.
 */
export async function countLeaveDays(
  db: Database,
  employeeId: number,
  type: LeaveType,
  from: string,
  to: string,
  half: "first" | "second" | null,
): Promise<{ days: number; workDays: string[] }> {
  const result = await computeAttendance(db, { from, to, employeeIds: [employeeId] });
  const days = result.days.get(employeeId) ?? [];
  const counted = days.filter((d) => (type.countsOffDays ? d.kind !== "not_employed" : d.kind === "work")).map((d) => d.date);
  if (half) return { days: counted.length ? 0.5 : 0, workDays: counted };
  return { days: counted.length, workDays: counted };
}

/** Leave already asked for or approved that overlaps these dates. */
export async function overlappingLeave(db: Database, employeeId: number, from: string, to: string, half: "first" | "second" | null, exceptId?: number) {
  const rows = await db
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.employeeId, employeeId),
        inArray(leaveRequests.status, ["pending", "approved"]),
        lte(leaveRequests.fromDate, to),
        gte(leaveRequests.toDate, from),
        exceptId ? ne(leaveRequests.id, exceptId) : undefined,
      ),
    );
  // Two half days on the same day are fine if they are different halves.
  return rows.filter((r) => !(half && r.halfDay && r.halfDay !== half && r.fromDate === r.toDate && from === to));
}

export async function personDates(db: Database, ids: number[]): Promise<PersonDates[]> {
  if (!ids.length) return [];
  return db
    .select({ id: employees.id, joinedOn: employees.joinedOn, leftOn: employees.leftOn, gender: employees.gender })
    .from(employees)
    .where(inArray(employees.id, ids));
}

export { daysBetween };

export interface LeaveCheck {
  days: number;
  balance: Balance | null;
  /** Reasons the request cannot be made. Empty when it can. */
  problems: string[];
}

/** Everything that stops a request, and how many days it takes. Used for previews and before saving. */
export async function checkLeaveRequest(
  db: Database,
  input: { employeeId: number; type: LeaveType; from: string; to: string; half: "first" | "second" | null; today: string; exceptId?: number },
): Promise<LeaveCheck> {
  const { type, from, to, half } = input;
  const problems: string[] = [];
  const [person] = await personDates(db, [input.employeeId]);
  if (!person) return { days: 0, balance: null, problems: ["That employee does not exist."] };
  if (!type.active) problems.push(`${type.name} is switched off.`);
  if (to < from) problems.push("The last day is before the first day.");
  if (daysInclusive(from, to) > 400) problems.push("Leave can be at most 400 days long.");
  if (half && from !== to) problems.push("A half day must start and end on the same day.");
  if (half && !type.allowHalfDay) problems.push(`${type.name} cannot be taken as half days.`);
  if (type.gender && person.gender !== type.gender) {
    problems.push(person.gender ? `${type.name} is only for ${type.gender === "female" ? "women" : type.gender === "male" ? "men" : "people of another gender"}.` : `Set this person's gender on their profile to use ${type.name}.`);
  }
  if (person.joinedOn && from < person.joinedOn) problems.push("The leave starts before this person joined.");
  if (person.leftOn && to > person.leftOn) problems.push("The leave ends after this person left.");
  const eligible = eligibleFrom(type, person);
  if (eligible && from < eligible) problems.push(`${type.name} can be taken from ${eligible}, after ${type.eligibleAfterDays} days of service.`);
  if (problems.length) return { days: 0, balance: null, problems };

  const { days } = await countLeaveDays(db, input.employeeId, type, from, to, half);
  if (days === 0) problems.push("There are no working days in those dates.");
  if (type.maxPerRequest !== null && days > type.maxPerRequest) problems.push(`${type.name} can be at most ${type.maxPerRequest} days at a time.`);
  const overlap = await overlappingLeave(db, input.employeeId, from, to, half, input.exceptId);
  if (overlap.length) problems.push(`This overlaps leave already ${overlap[0]!.status === "approved" ? "approved" : "asked for"} from ${overlap[0]!.fromDate} to ${overlap[0]!.toDate}.`);

  const year = Number(from.slice(0, 4));
  const asOf = year === Number(input.today.slice(0, 4)) ? input.today : yearEnd(year);
  const balance = (await leaveBalances(db, [person], year, asOf, { types: [type] })).get(person.id)?.[0] ?? null;
  if (balance && balance.available !== null && !type.allowNegative) {
    // Leave already waiting for approval is set aside too, except this request itself when it is being decided.
    const mine = input.exceptId ? (await db.select().from(leaveRequests).where(eq(leaveRequests.id, input.exceptId)))[0] : undefined;
    const pendingOthers = balance.pending - (mine?.status === "pending" ? mine.days : 0);
    const left = round2(balance.available - pendingOthers);
    if (days > left) problems.push(`Only ${Math.max(0, left)} day${left === 1 ? "" : "s"} of ${type.name} left${pendingOthers > 0 ? ` (${pendingOthers} more waiting for approval)` : ""}.`);
  }
  return { days, balance, problems };
}
