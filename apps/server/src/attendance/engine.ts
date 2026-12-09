/**
 * Daily attendance from raw punches.
 *
 * Every punch is just a moment: the device's own In/Out label is ignored, because
 * the P205 picks it from the time of day. A person's first punch of a day is their
 * arrival and the last one their departure. In between, punches go out and in by
 * turn: 10:00 in, 11:00 out, 12:00 back in, 20:00 out. The time between going out
 * and coming back (here an hour) is time away, which can be left out of the hours worked.
 *
 * Which day a punch belongs to: each day owns the time from a boundary before its
 * shift to the boundary before the next day's shift. The boundary sits halfway
 * between one shift's end and the next one's start, but never earlier than
 * "check-in opens" before the next start. A 09:00–18:00 shift with check-in
 * opening 4 hours early owns 05:00 to 05:00, so someone working past midnight is
 * still counted on the right day, and a 22:00–06:00 night shift owns 18:00 to 18:00.
 */

import { parseClock, weekday, zonedTime } from "./time.js";

export interface ShiftRules {
  id: number;
  name: string;
  startTime: string;
  endTime: string;
  graceMinutes: number;
  earlyLeaveGraceMinutes: number;
  halfDayMinutes: number | null;
  checkInOpensMinutes: number;
  overtime: boolean;
  overtimeMinimumMinutes: number;
  overtimeRoundingMinutes: number;
  weeklyOffDays: number[];
}

export type DayKind = "work" | "weekly_off" | "holiday" | "not_employed";

export type DayStatus =
  | "present"
  | "late"
  | "half_day"
  | "absent"
  | "not_in_yet"
  | "upcoming"
  | "off"
  | "holiday"
  | "worked_off"
  | "leave"
  | "not_employed";

/** Approved leave on a day. */
export interface DayLeave {
  requestId: number;
  typeId: number;
  name: string;
  code: string;
  paid: boolean;
  /** Half-day leave: which half. Null for a whole day. */
  half: "first" | "second" | null;
  /** The type counts weekly days off and holidays as leave (maternity leave). */
  countsOffDays: boolean;
}

export interface DayPlan {
  date: string;
  kind: DayKind;
  holidayName: string | null;
  /** The shift whose times apply. On an off day it is the person's usual shift, used to place punches. */
  shift: ShiftRules;
  /** True when a roster entry set this day. */
  rostered: boolean;
  /** Approved leave that counts on this day. */
  leave: DayLeave | null;
  start: Date;
  end: Date;
}

export interface PunchMoment {
  at: Date;
  /** Added by hand through an approved correction. */
  manual: boolean;
  /** Punched from the employee portal (and approved). */
  portal?: boolean;
}

export interface EvaluateOptions {
  /** Leave time away during the day out of the hours worked and overtime. */
  deductTimeAway?: boolean;
}

export interface DayResult {
  date: string;
  kind: DayKind;
  holidayName: string | null;
  shiftId: number;
  shiftName: string;
  rostered: boolean;
  leave: DayLeave | null;
  expectedIn: string | null;
  expectedOut: string | null;
  in: string | null;
  out: string | null;
  punches: { at: string; manual: boolean; portal: boolean }[];
  workedMinutes: number;
  /** Time out between punches during the day: from going out to coming back. */
  awayMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeMinutes: number;
  status: DayStatus;
  late: boolean;
  earlyLeave: boolean;
  halfDay: boolean;
  /** Arrival or departure is missing once the day is over. */
  missedPunch: boolean;
  /** Arrived and has not punched out yet (today only). Worked minutes then count up to now. */
  stillIn: boolean;
  /** At least one punch came from an approved correction. */
  manual: boolean;
  /** At least one punch came from the employee portal. */
  portal: boolean;
}

/** Punches this close to the one before are a double tap and are ignored. */
export const DOUBLE_TAP_MS = 2 * 60_000;
const MINUTE = 60_000;

export interface PlanInput {
  date: string;
  /** The person's regular shift on that date. */
  regular: ShiftRules;
  /** A roster entry: a shift for that day, or null for a day off. Undefined: no entry. */
  roster?: ShiftRules | null;
  holidayName?: string | null;
  employed: boolean;
  leave?: DayLeave | null;
}

export function planDay(input: PlanInput, timeZone: string): DayPlan {
  const { date, regular, roster } = input;
  let shift = regular;
  let kind: DayKind;
  if (roster !== undefined) {
    // A roster entry beats the weekly off day and holidays: it is an explicit decision.
    if (roster) {
      shift = roster;
      kind = "work";
    } else kind = "weekly_off";
  } else if (input.holidayName) kind = "holiday";
  else kind = regular.weeklyOffDays.includes(weekday(date)) ? "weekly_off" : "work";
  if (!input.employed) kind = "not_employed";

  const startMinute = parseClock(shift.startTime);
  let endMinute = parseClock(shift.endTime);
  if (endMinute <= startMinute) endMinute += 24 * 60; // ends the next day
  // Leave counts on working days, and on every day for types such as maternity leave.
  const leave = input.leave && (kind === "work" || (kind !== "not_employed" && input.leave.countsOffDays)) ? input.leave : null;
  return {
    date,
    kind,
    holidayName: kind === "holiday" ? (input.holidayName ?? null) : null,
    shift,
    rostered: roster !== undefined,
    leave: leave && kind !== "work" ? { ...leave, half: null } : leave,
    start: zonedTime(date, startMinute, timeZone),
    end: zonedTime(date, endMinute, timeZone),
  };
}

/** Where one day stops owning punches and the next day starts. */
export function boundaryBetween(a: DayPlan, b: DayPlan): Date {
  const midpoint = (a.end.getTime() + b.start.getTime()) / 2;
  const opens = b.start.getTime() - b.shift.checkInOpensMinutes * MINUTE;
  return new Date(Math.max(midpoint, opens));
}

/**
 * Put each punch in the day that owns it. `plans` must be consecutive days.
 * The first and last plans only bound the others: their own windows are open-ended
 * on the outer side, so pass one extra day on each side of the range you report.
 */
export function assignPunches(plans: DayPlan[], punches: PunchMoment[]): PunchMoment[][] {
  const bounds = plans.slice(1).map((p, i) => boundaryBetween(plans[i]!, p).getTime());
  const out: PunchMoment[][] = plans.map(() => []);
  const sorted = [...punches].sort((a, b) => a.at.getTime() - b.at.getTime());
  let day = 0;
  for (const punch of sorted) {
    const t = punch.at.getTime();
    while (day < bounds.length && t >= bounds[day]!) day++;
    out[day]!.push(punch);
  }
  return out;
}

/** The window a day owns: [start, end). */
export function windowOf(plans: DayPlan[], index: number): { start: Date; end: Date } {
  const plan = plans[index]!;
  const prev = plans[index - 1];
  const next = plans[index + 1];
  return {
    start: prev ? boundaryBetween(prev, plan) : new Date(plan.start.getTime() - plan.shift.checkInOpensMinutes * MINUTE),
    end: next ? boundaryBetween(plan, next) : new Date(plan.end.getTime() + 8 * 60 * MINUTE),
  };
}

function withoutDoubleTaps(punches: PunchMoment[]): PunchMoment[] {
  const sorted = [...punches].sort((a, b) => a.at.getTime() - b.at.getTime());
  const kept: PunchMoment[] = [];
  for (const p of sorted) {
    const last = kept[kept.length - 1];
    if (last && p.at.getTime() - last.at.getTime() < DOUBLE_TAP_MS) {
      if (p.manual) last.manual = true;
      if (p.portal) last.portal = true;
      continue;
    }
    kept.push({ ...p });
  }
  return kept;
}

const minutes = (ms: number) => Math.max(0, Math.floor(ms / MINUTE));

export function evaluateDay(plan: DayPlan, punches: PunchMoment[], window: { start: Date; end: Date }, now: Date, options: EvaluateOptions = {}): DayResult {
  const list = withoutDoubleTaps(punches);
  const isWork = plan.kind === "work";
  const base: DayResult = {
    date: plan.date,
    kind: plan.kind,
    holidayName: plan.holidayName,
    shiftId: plan.shift.id,
    shiftName: plan.shift.name,
    rostered: plan.rostered,
    leave: plan.leave,
    expectedIn: isWork ? plan.start.toISOString() : null,
    expectedOut: isWork ? plan.end.toISOString() : null,
    in: null,
    out: null,
    punches: list.map((p) => ({ at: p.at.toISOString(), manual: p.manual, portal: !!p.portal })),
    workedMinutes: 0,
    awayMinutes: 0,
    lateMinutes: 0,
    earlyLeaveMinutes: 0,
    overtimeMinutes: 0,
    status: "upcoming",
    late: false,
    earlyLeave: false,
    halfDay: false,
    missedPunch: false,
    stillIn: false,
    manual: list.some((p) => p.manual),
    portal: list.some((p) => p.portal),
  };

  if (plan.kind === "not_employed") return { ...base, punches: [], manual: false, portal: false, status: "not_employed" };
  const fullLeave = plan.leave && plan.leave.half === null;

  const windowOver = now >= window.end;
  const shiftOver = now >= plan.end;

  if (list.length === 0) {
    if (fullLeave) return { ...base, status: "leave" };
    if (plan.kind === "holiday") return { ...base, status: "holiday" };
    if (plan.kind === "weekly_off") return { ...base, status: "off" };
    if (shiftOver) return { ...base, status: "absent" };
    return { ...base, status: now < window.start ? "upcoming" : "not_in_yet" };
  }

  let arrival: Date | null = list[0]!.at;
  let departure: Date | null = list.length > 1 ? list[list.length - 1]!.at : null;
  const odd = list.length % 2 === 1;

  if (list.length === 1 && isWork && shiftOver) {
    // One punch after the shift: was it the arrival or the departure? Whichever
    // half of the shift it is closer to.
    const middle = (plan.start.getTime() + plan.end.getTime()) / 2;
    if (arrival.getTime() >= middle) {
      departure = arrival;
      arrival = null;
    }
  }
  // While the day is still open, an odd number of punches means the person is in.
  const stillIn = !windowOver && odd && arrival !== null;
  if (stillIn) departure = null;

  // Going out and coming back: punches 2 and 3, 4 and 5, and so on.
  let awayMs = 0;
  for (let i = 1; i + 1 < list.length; i += 2) awayMs += list[i + 1]!.at.getTime() - list[i]!.at.getTime();
  const deduct = !!options.deductTimeAway;
  // The stretches inside: from each arrival to the next time out.
  const inside: [number, number][] = [];
  if (arrival && departure) {
    if (deduct && list.length > 2) {
      for (let i = 0; i + 1 < list.length; i += 2) inside.push([list[i]!.at.getTime(), list[i + 1]!.at.getTime()]);
    } else inside.push([arrival.getTime(), departure.getTime()]);
  }
  let worked = arrival && departure ? minutes(departure.getTime() - arrival.getTime() - (deduct ? awayMs : 0)) : 0;

  let late = false;
  let lateMinutes = 0;
  let earlyLeave = false;
  let earlyLeaveMinutes = 0;
  let halfDay = false;
  // Half-day leave excuses that half: no late arrival in the morning, no early leave in the afternoon.
  const half = plan.leave?.half ?? null;
  if (isWork && !fullLeave) {
    if (half !== "first" && arrival && arrival.getTime() > plan.start.getTime() + plan.shift.graceMinutes * MINUTE) {
      late = true;
      lateMinutes = minutes(arrival.getTime() - plan.start.getTime());
    }
    if (half !== "second" && departure && shiftOver && departure.getTime() < plan.end.getTime() - plan.shift.earlyLeaveGraceMinutes * MINUTE) {
      earlyLeave = true;
      earlyLeaveMinutes = minutes(plan.end.getTime() - departure.getTime());
    }
    if (!half && plan.shift.halfDayMinutes !== null && arrival && departure && shiftOver && worked < plan.shift.halfDayMinutes) {
      halfDay = true;
    }
  }

  // In right now: worked so far, up to this minute. Screens keep counting from here.
  if (stillIn && arrival) {
    const since = list[list.length - 1]!.at.getTime();
    let done = 0;
    for (let i = 0; i + 1 < list.length; i += 2) done += list[i + 1]!.at.getTime() - list[i]!.at.getTime();
    worked = deduct ? minutes(done + Math.max(0, now.getTime() - since)) : minutes(now.getTime() - arrival.getTime());
  }

  let overtimeMinutes = 0;
  if (plan.shift.overtime && arrival && departure) {
    // On a working day, the time inside after the shift ends.
    const raw = isWork ? minutes(inside.reduce((sum, [from, to]) => sum + Math.max(0, to - Math.max(from, plan.end.getTime())), 0)) : worked;
    if (raw >= plan.shift.overtimeMinimumMinutes) {
      const step = plan.shift.overtimeRoundingMinutes;
      overtimeMinutes = step > 0 ? Math.floor(raw / step) * step : raw;
    }
  }

  const status: DayStatus = fullLeave ? "leave" : !isWork ? "worked_off" : halfDay ? "half_day" : late ? "late" : "present";
  return {
    ...base,
    in: arrival?.toISOString() ?? null,
    out: departure?.toISOString() ?? null,
    workedMinutes: worked,
    awayMinutes: minutes(awayMs),
    lateMinutes,
    earlyLeaveMinutes,
    overtimeMinutes,
    status,
    late,
    earlyLeave,
    halfDay,
    missedPunch: !fullLeave && windowOver && (odd || arrival === null || departure === null),
    stillIn,
  };
}

export interface Totals {
  /** Working days in the period, including days still to come. */
  scheduled: number;
  present: number;
  late: number;
  halfDay: number;
  absent: number;
  off: number;
  holiday: number;
  workedOff: number;
  missedPunch: number;
  earlyLeave: number;
  /** Leave days, counting half days as 0.5. */
  leave: number;
  paidLeave: number;
  unpaidLeave: number;
  workedMinutes: number;
  awayMinutes: number;
  overtimeMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
}

export function emptyTotals(): Totals {
  return {
    scheduled: 0,
    present: 0,
    late: 0,
    halfDay: 0,
    absent: 0,
    off: 0,
    holiday: 0,
    workedOff: 0,
    missedPunch: 0,
    earlyLeave: 0,
    leave: 0,
    paidLeave: 0,
    unpaidLeave: 0,
    workedMinutes: 0,
    awayMinutes: 0,
    overtimeMinutes: 0,
    lateMinutes: 0,
    earlyLeaveMinutes: 0,
  };
}

export function addToTotals(t: Totals, d: DayResult): Totals {
  if (d.kind === "work") t.scheduled++;
  if (d.status === "present" || d.status === "late" || d.status === "half_day") t.present++;
  if (d.late) t.late++;
  if (d.halfDay) t.halfDay++;
  // Absent with half a day of leave: the other half is the absence.
  if (d.status === "absent") t.absent += d.leave?.half ? 0.5 : 1;
  if (d.leave) {
    const n = d.leave.half ? 0.5 : 1;
    t.leave += n;
    if (d.leave.paid) t.paidLeave += n;
    else t.unpaidLeave += n;
  }
  if (d.kind === "weekly_off") t.off++;
  if (d.kind === "holiday") t.holiday++;
  if (d.status === "worked_off") t.workedOff++;
  if (d.missedPunch) t.missedPunch++;
  if (d.earlyLeave) t.earlyLeave++;
  t.workedMinutes += d.workedMinutes;
  t.awayMinutes += d.awayMinutes;
  t.overtimeMinutes += d.overtimeMinutes;
  t.lateMinutes += d.lateMinutes;
  t.earlyLeaveMinutes += d.earlyLeaveMinutes;
  return t;
}
