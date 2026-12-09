import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, or, type SQL } from "drizzle-orm";
import type { Database } from "../db/index.js";
import {
  attendanceCorrections,
  branches,
  companySettings,
  departments,
  designations,
  employees,
  employeeShifts,
  holidays,
  leaveRequests,
  leaveTypes,
  punches,
  rosterEntries,
  shiftRuleHistory,
  shifts,
  type ShiftRuleSet,
} from "../db/schema.js";
import { assignPunches, evaluateDay, planDay, windowOf, type DayLeave, type DayResult, type PunchMoment, type ShiftRules } from "./engine.js";
import { addDays, daysBetween, zonedTime } from "./time.js";

export interface AttendanceFilter {
  from: string;
  to: string;
  employeeIds?: number[];
  branchId?: number;
  departmentId?: number;
  now?: Date;
}

export interface AttendanceEmployee {
  id: number;
  code: string;
  nameEn: string;
  nameBn: string | null;
  deviceUserId: string | null;
  branchId: number | null;
  departmentId: number | null;
  branch: string | null;
  department: string | null;
  designation: string | null;
  joinedOn: string | null;
  leftOn: string | null;
  status: "active" | "left";
}

export interface AttendanceResult {
  timeZone: string;
  employees: AttendanceEmployee[];
  /** Days from `from` to `to` for each employee, by employee id. */
  days: Map<number, DayResult[]>;
}

/** The company's time zone and how it writes times of day. */
/** The company's rules for counting time: whether time away during the day is worked. */
export async function companyCounting(db: Database): Promise<{ timeZone: string; deductTimeAway: boolean }> {
  const [row] = await db.select({ timeZone: companySettings.timeZone, deductTimeAway: companySettings.deductTimeAway }).from(companySettings).limit(1);
  return { timeZone: row?.timeZone ?? "Asia/Dhaka", deductTimeAway: row?.deductTimeAway ?? true };
}

export async function companyClock(db: Database): Promise<{ timeZone: string; timeFormat: "12h" | "24h" }> {
  const [row] = await db.select({ timeZone: companySettings.timeZone, timeFormat: companySettings.timeFormat }).from(companySettings).limit(1);
  return { timeZone: row?.timeZone ?? "Asia/Dhaka", timeFormat: row?.timeFormat ?? "12h" };
}

export async function companyTimeZone(db: Database): Promise<string> {
  const [row] = await db.select({ timeZone: companySettings.timeZone }).from(companySettings).limit(1);
  return row?.timeZone ?? "Asia/Dhaka";
}

export function toRules(row: typeof shifts.$inferSelect): ShiftRules {
  return { id: row.id, name: row.name, ...ruleSetOf(row) };
}

/** Just the rules of a shift row: what attendance depends on, without the name. */
export function ruleSetOf(row: ShiftRuleSet): ShiftRuleSet {
  return {
    startTime: row.startTime,
    endTime: row.endTime,
    graceMinutes: row.graceMinutes,
    earlyLeaveGraceMinutes: row.earlyLeaveGraceMinutes,
    halfDayMinutes: row.halfDayMinutes,
    checkInOpensMinutes: row.checkInOpensMinutes,
    overtime: row.overtime,
    overtimeMinimumMinutes: row.overtimeMinimumMinutes,
    overtimeRoundingMinutes: row.overtimeRoundingMinutes,
    weeklyOffDays: row.weeklyOffDays,
  };
}

/** Used only if every shift was somehow removed, so attendance still works. */
const FALLBACK_SHIFT: ShiftRules = {
  id: 0,
  name: "No shift",
  startTime: "09:00",
  endTime: "18:00",
  graceMinutes: 15,
  earlyLeaveGraceMinutes: 0,
  halfDayMinutes: null,
  checkInOpensMinutes: 240,
  overtime: false,
  overtimeMinimumMinutes: 30,
  overtimeRoundingMinutes: 0,
  weeklyOffDays: [5],
};

/** Employees who worked for the company at any point in the period. */
export async function employeesInPeriod(db: Database, filter: AttendanceFilter): Promise<AttendanceEmployee[]> {
  const where: SQL[] = [
    or(isNull(employees.joinedOn), lte(employees.joinedOn, filter.to))!,
    or(isNull(employees.leftOn), gte(employees.leftOn, filter.from))!,
    // Someone marked as left without a date has no period to report on.
    or(eq(employees.status, "active"), isNotNull(employees.leftOn))!,
  ];
  if (filter.employeeIds) where.push(inArray(employees.id, filter.employeeIds.length ? filter.employeeIds : [-1]));
  if (filter.branchId) where.push(eq(employees.branchId, filter.branchId));
  if (filter.departmentId) where.push(eq(employees.departmentId, filter.departmentId));
  return db
    .select({
      id: employees.id,
      code: employees.code,
      nameEn: employees.nameEn,
      nameBn: employees.nameBn,
      deviceUserId: employees.deviceUserId,
      branchId: employees.branchId,
      departmentId: employees.departmentId,
      branch: branches.name,
      department: departments.name,
      designation: designations.name,
      joinedOn: employees.joinedOn,
      leftOn: employees.leftOn,
      status: employees.status,
    })
    .from(employees)
    .leftJoin(branches, eq(branches.id, employees.branchId))
    .leftJoin(departments, eq(departments.id, employees.departmentId))
    .leftJoin(designations, eq(designations.id, employees.designationId))
    .where(and(...where))
    .orderBy(asc(employees.nameEn));
}

/**
 * Compute attendance for a period. Everything is derived from punches and the
 * rules each day had, so nothing goes stale when a punch or correction changes,
 * and changing a shift from a date leaves the days before it as they were.
 */
export async function computeAttendance(db: Database, filter: AttendanceFilter): Promise<AttendanceResult> {
  const { timeZone, deductTimeAway } = await companyCounting(db);
  const now = filter.now ?? new Date();
  const people = await employeesInPeriod(db, filter);
  const days = new Map<number, DayResult[]>();
  if (people.length === 0) return { timeZone, employees: people, days };

  const ids = people.map((p) => p.id);
  // One extra day on each side: those days bound the windows of the first and last day.
  const padFrom = addDays(filter.from, -1);
  const padTo = addDays(filter.to, 1);

  const allShifts = (await db.select().from(shifts)).map((s) => ({ row: s, rules: toRules(s) }));
  const defaultShift = allShifts.find((s) => s.row.isDefault)?.rules ?? allShifts[0]?.rules ?? FALLBACK_SHIFT;
  const earlierRules = await db
    .select()
    .from(shiftRuleHistory)
    .where(gte(shiftRuleHistory.until, addDays(padFrom, 1)))
    .orderBy(asc(shiftRuleHistory.until));
  const rulesFor = shiftRulesOn(
    allShifts.map((s) => s.rules),
    earlierRules,
  );

  const assignments = await db
    .select()
    .from(employeeShifts)
    .where(and(inArray(employeeShifts.employeeId, ids), lte(employeeShifts.effectiveFrom, padTo)))
    .orderBy(asc(employeeShifts.effectiveFrom));
  const assignmentsBy = groupBy(assignments, (a) => a.employeeId);

  const roster = await db
    .select()
    .from(rosterEntries)
    .where(and(inArray(rosterEntries.employeeId, ids), gte(rosterEntries.date, padFrom), lte(rosterEntries.date, padTo)));
  const rosterBy = new Map(roster.map((r) => [`${r.employeeId}:${r.date}`, r.shiftId]));

  const holidayRows = await db.select().from(holidays).where(and(gte(holidays.date, padFrom), lte(holidays.date, padTo)));

  // Punches: generous bounds, then each day keeps only what falls in its window.
  const rangeStart = zonedTime(padFrom, -24 * 60, timeZone);
  const rangeEnd = zonedTime(padTo, 3 * 24 * 60, timeZone);
  const deviceIds = people.map((p) => p.deviceUserId).filter((v): v is string => !!v);
  const punchRows = deviceIds.length
    ? await db
        .select({ userId: punches.deviceUserId, at: punches.punchedAt })
        .from(punches)
        .where(and(inArray(punches.deviceUserId, deviceIds), gte(punches.punchedAt, rangeStart), lte(punches.punchedAt, rangeEnd)))
    : [];
  const punchesByUser = groupBy(punchRows, (p) => p.userId);

  const corrections = await db
    .select({ employeeId: attendanceCorrections.employeeId, at: attendanceCorrections.at, source: attendanceCorrections.source })
    .from(attendanceCorrections)
    .where(
      and(
        inArray(attendanceCorrections.employeeId, ids),
        eq(attendanceCorrections.status, "approved"),
        gte(attendanceCorrections.at, rangeStart),
        lte(attendanceCorrections.at, rangeEnd),
      ),
    );
  const correctionsBy = groupBy(corrections, (c) => c.employeeId);

  const leaveRows = await db
    .select({ request: leaveRequests, type: leaveTypes })
    .from(leaveRequests)
    .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
    .where(
      and(
        inArray(leaveRequests.employeeId, ids),
        eq(leaveRequests.status, "approved"),
        lte(leaveRequests.fromDate, padTo),
        gte(leaveRequests.toDate, padFrom),
      ),
    );
  const leaveBy = groupBy(leaveRows, (l) => l.request.employeeId);
  const leaveOn = (employeeId: number, date: string): DayLeave | null => {
    const hit = leaveBy.get(employeeId)?.find((l) => l.request.fromDate <= date && date <= l.request.toDate);
    if (!hit) return null;
    return {
      requestId: hit.request.id,
      typeId: hit.type.id,
      name: hit.type.name,
      code: hit.type.code,
      paid: hit.type.paid,
      half: hit.request.halfDay,
      countsOffDays: hit.type.countsOffDays,
    };
  };

  const dates = daysBetween(padFrom, padTo);
  for (const person of people) {
    const history = assignmentsBy.get(person.id) ?? [];
    const plans = dates.map((date) => {
      // The latest assignment on or before the day; the default shift otherwise.
      let regular = rulesFor(defaultShift, date);
      for (const a of history) if (a.effectiveFrom <= date) regular = rulesFor(a.shiftId, date) ?? regular;
      const key = `${person.id}:${date}`;
      const rostered = rosterBy.get(key);
      const rosterShift = rosterBy.has(key) ? (rostered === null ? null : (rulesFor(rostered!, date) ?? regular)) : undefined;
      const holiday = holidayRows.find((h) => h.date === date && (h.branchId === null || h.branchId === person.branchId));
      const employed = (!person.joinedOn || person.joinedOn <= date) && (!person.leftOn || date <= person.leftOn);
      return planDay({ date, regular, roster: rosterShift, holidayName: holiday?.name ?? null, employed, leave: leaveOn(person.id, date) }, timeZone);
    });

    const moments: PunchMoment[] = [
      ...(person.deviceUserId ? (punchesByUser.get(person.deviceUserId) ?? []) : []).flatMap((p) => (p.at ? [{ at: p.at, manual: false }] : [])),
      ...(correctionsBy.get(person.id) ?? []).map((c) => (c.source === "portal" ? { at: c.at, manual: false, portal: true } : { at: c.at, manual: true })),
    ];
    const assigned = assignPunches(plans, moments);
    const result: DayResult[] = [];
    for (let i = 1; i < plans.length - 1; i++) {
      result.push(evaluateDay(plans[i]!, assigned[i]!, windowOf(plans, i), now, { deductTimeAway }));
    }
    days.set(person.id, result);
  }
  return { timeZone, employees: people, days };
}

/**
 * Look up the rules a shift had on a day. `history` holds earlier rules, each
 * for the days before its `until`; past the last one, the shift's current rules apply.
 */
export function shiftRulesOn(current: ShiftRules[], history: { shiftId: number; until: string; rules: ShiftRuleSet }[]) {
  const byId = new Map(current.map((r) => [r.id, r]));
  const historyBy = groupBy(
    [...history].sort((a, b) => a.until.localeCompare(b.until)),
    (h) => h.shiftId,
  );
  function rulesFor(shift: ShiftRules, date: string): ShiftRules;
  function rulesFor(shiftId: number, date: string): ShiftRules | undefined;
  function rulesFor(shift: number | ShiftRules, date: string): ShiftRules | undefined {
    const base = typeof shift === "number" ? byId.get(shift) : shift;
    if (!base) return undefined;
    const earlier = historyBy.get(base.id)?.find((h) => date < h.until);
    return earlier ? { id: base.id, name: base.name, ...ruleSetOf(earlier.rules) } : base;
  }
  return rulesFor;
}

function groupBy<T, K>(items: T[], key: (item: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return map;
}
