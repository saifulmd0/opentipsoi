import { describe, expect, it } from "vitest";
import {
  addToTotals,
  assignPunches,
  emptyTotals,
  evaluateDay,
  planDay,
  windowOf,
  type DayResult,
  type PlanInput,
  type ShiftRules,
} from "../src/attendance/engine.js";
import { addDays, clockOf, clockText, dayKeyOf, daysBetween, monthRange, weekday, zonedTime } from "../src/attendance/time.js";

const TZ = "Asia/Dhaka";

const GENERAL: ShiftRules = {
  id: 1,
  name: "General",
  startTime: "09:00",
  endTime: "18:00",
  graceMinutes: 15,
  earlyLeaveGraceMinutes: 0,
  halfDayMinutes: 240,
  checkInOpensMinutes: 240,
  overtime: true,
  overtimeMinimumMinutes: 30,
  overtimeRoundingMinutes: 30,
  weeklyOffDays: [5],
};
const NIGHT: ShiftRules = { ...GENERAL, id: 2, name: "Night", startTime: "22:00", endTime: "06:00", weeklyOffDays: [5] };

/** A moment in Dhaka: at("2026-12-01 09:05"). */
const at = (s: string) => new Date(`${s.replace(" ", "T")}:00+06:00`);

/**
 * Attendance for one day, the way the service computes it: plans for the day
 * before and after bound its window.
 */
function day(date: string, punchTimes: string[], now: string, opts: Partial<PlanInput> & { shift?: ShiftRules; manual?: string[]; deductTimeAway?: boolean } = {}): DayResult {
  const shift = opts.shift ?? GENERAL;
  const dates = [addDays(date, -1), date, addDays(date, 1)];
  const plans = dates.map((d) =>
    planDay({ date: d, regular: shift, employed: true, ...(d === date ? { roster: opts.roster, holidayName: opts.holidayName, employed: opts.employed ?? true, leave: opts.leave } : {}) }, TZ),
  );
  const punches = [...punchTimes.map((p) => ({ at: at(p), manual: false })), ...(opts.manual ?? []).map((p) => ({ at: at(p), manual: true }))];
  const assigned = assignPunches(plans, punches);
  return evaluateDay(plans[1]!, assigned[1]!, windowOf(plans, 1), at(now), { deductTimeAway: opts.deductTimeAway });
}

describe("calendar helpers", () => {
  it("writes times of day in 12-hour or 24-hour form", () => {
    const at = new Date("2026-03-10T15:05:00Z"); // 21:05 in Dhaka
    expect(clockText(at, "Asia/Dhaka")).toBe("9:05 PM");
    expect(clockText(at, "Asia/Dhaka", "24h")).toBe("21:05");
    expect(clockText(new Date("2026-03-10T18:30:00Z"), "Asia/Dhaka", "12h")).toBe("12:30 AM");
    expect(clockText(new Date("2026-03-10T06:00:00Z"), "Asia/Dhaka", "12h")).toBe("12:00 PM");
    expect(clockText(new Date("2026-03-10T03:07:00Z"), "Asia/Dhaka", "24h")).toBe("09:07");
    expect(clockOf("00:15")).toBe("12:15 AM");
    expect(clockOf("09:00", "12h")).toBe("9:00 AM");
    expect(clockOf("18:30", "24h")).toBe("18:30");
  });

  it("converts Dhaka wall-clock times", () => {
    expect(zonedTime("2026-12-01", 9 * 60, TZ).toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(zonedTime("2026-12-01", 30 * 60, TZ).toISOString()).toBe("2026-12-02T00:00:00.000Z");
    expect(zonedTime("2026-12-01", -120, TZ).toISOString()).toBe("2026-11-30T16:00:00.000Z");
    expect(dayKeyOf(new Date("2026-11-30T18:30:00Z"), TZ)).toBe("2026-12-01");
  });

  it("works in a zone with daylight saving", () => {
    // London switches to summer time on 29 March 2026.
    expect(zonedTime("2026-03-28", 9 * 60, "Europe/London").toISOString()).toBe("2026-03-28T09:00:00.000Z");
    expect(zonedTime("2026-03-30", 9 * 60, "Europe/London").toISOString()).toBe("2026-03-30T08:00:00.000Z");
  });

  it("does date arithmetic", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(weekday("2026-12-04")).toBe(5); // a Friday
    expect(daysBetween("2026-11-29", "2026-12-02")).toEqual(["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]);
    expect(monthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });
});

describe("a working day", () => {
  it("is present when the person arrives within the grace time", () => {
    const d = day("2026-12-01", ["2026-12-01 09:14", "2026-12-01 18:05"], "2026-12-02 10:00");
    expect(d).toMatchObject({ status: "present", late: false, workedMinutes: 531, overtimeMinutes: 0, missedPunch: false });
    expect(d.in).toBe(at("2026-12-01 09:14").toISOString());
    expect(d.out).toBe(at("2026-12-01 18:05").toISOString());
  });

  it("counts late minutes from the shift start once past the grace time", () => {
    const d = day("2026-12-01", ["2026-12-01 09:40", "2026-12-01 18:00"], "2026-12-02 10:00");
    expect(d).toMatchObject({ status: "late", late: true, lateMinutes: 40 });
  });

  it("is not in yet during the shift, absent once it has ended", () => {
    expect(day("2026-12-01", [], "2026-12-01 04:00").status).toBe("upcoming");
    expect(day("2026-12-01", [], "2026-12-01 09:30").status).toBe("not_in_yet");
    expect(day("2026-12-01", [], "2026-12-01 18:01").status).toBe("absent");
  });

  it("shows the person as still in until they punch out", () => {
    const d = day("2026-12-01", ["2026-12-01 08:58"], "2026-12-01 13:00");
    expect(d).toMatchObject({ status: "present", stillIn: true, out: null, missedPunch: false });
    const lunch = day("2026-12-01", ["2026-12-01 08:58", "2026-12-01 13:00", "2026-12-01 14:00"], "2026-12-01 15:00");
    expect(lunch).toMatchObject({ stillIn: true, out: null });
  });

  it("flags a missing punch once the day is over", () => {
    const d = day("2026-12-01", ["2026-12-01 08:58"], "2026-12-02 12:00");
    expect(d).toMatchObject({ status: "present", missedPunch: true, out: null, workedMinutes: 0 });
  });

  it("treats a lone punch late in the day as the departure", () => {
    const d = day("2026-12-01", ["2026-12-01 17:30"], "2026-12-02 12:00");
    expect(d).toMatchObject({ in: null, missedPunch: true, earlyLeave: true, earlyLeaveMinutes: 30, late: false });
  });

  it("ignores a double tap", () => {
    const d = day("2026-12-01", ["2026-12-01 09:00", "2026-12-01 09:01"], "2026-12-01 12:00");
    expect(d.punches).toHaveLength(1);
    expect(d.stillIn).toBe(true);
  });

  it("marks early leave and half days after the shift", () => {
    expect(day("2026-12-01", ["2026-12-01 09:00", "2026-12-01 17:20"], "2026-12-02 09:00")).toMatchObject({ earlyLeave: true, earlyLeaveMinutes: 40, status: "present" });
    expect(day("2026-12-01", ["2026-12-01 09:00", "2026-12-01 12:00"], "2026-12-02 09:00")).toMatchObject({ halfDay: true, status: "half_day" });
    // Not before the shift is over: they may still come back.
    expect(day("2026-12-01", ["2026-12-01 09:00", "2026-12-01 12:00"], "2026-12-01 12:30")).toMatchObject({ halfDay: false, earlyLeave: false });
  });

  it("counts overtime past the end, above the minimum, rounded down", () => {
    expect(day("2026-12-01", ["2026-12-01 09:00", "2026-12-01 18:20"], "2026-12-02 09:00").overtimeMinutes).toBe(0);
    expect(day("2026-12-01", ["2026-12-01 09:00", "2026-12-01 19:50"], "2026-12-02 09:00").overtimeMinutes).toBe(90);
    expect(day("2026-12-01", ["2026-12-01 09:00", "2026-12-01 19:50"], "2026-12-02 09:00", { shift: { ...GENERAL, overtime: false } }).overtimeMinutes).toBe(0);
  });

  it("keeps work past midnight on the day it started", () => {
    const d = day("2026-12-01", ["2026-12-01 09:00", "2026-12-02 01:30"], "2026-12-02 12:00");
    expect(d).toMatchObject({ workedMinutes: 990, overtimeMinutes: 450 });
    // The next morning's arrival belongs to the next day.
    const next = day("2026-12-02", ["2026-12-02 01:30", "2026-12-02 08:50"], "2026-12-02 12:00");
    expect(next.punches.map((p) => p.at)).toEqual([at("2026-12-02 08:50").toISOString()]);
  });

  it("counts hand-added punches and marks the day", () => {
    const d = day("2026-12-01", ["2026-12-01 09:00"], "2026-12-02 10:00", { manual: ["2026-12-01 18:00"] });
    expect(d).toMatchObject({ manual: true, missedPunch: false, workedMinutes: 540 });
  });
});

describe("going out and coming back", () => {
  // 10:00 in, 11:00 out, 12:00 back, 16:00 out, 17:00 back, 20:00 home.
  const punches = ["2026-12-01 10:00", "2026-12-01 11:00", "2026-12-01 12:00", "2026-12-01 16:00", "2026-12-01 17:00", "2026-12-01 20:00"];

  it("adds up the time away and, when asked, leaves it out of the hours worked", () => {
    const kept = day("2026-12-01", punches, "2026-12-02 10:00");
    expect(kept).toMatchObject({ workedMinutes: 600, awayMinutes: 120, overtimeMinutes: 120 });
    const deducted = day("2026-12-01", punches, "2026-12-02 10:00", { deductTimeAway: true });
    expect(deducted).toMatchObject({ workedMinutes: 480, awayMinutes: 120, overtimeMinutes: 120 });
    expect(deducted.in).toBe(at("2026-12-01 10:00").toISOString());
    expect(deducted.out).toBe(at("2026-12-01 20:00").toISOString());
    expect(deducted.punches).toHaveLength(6);
  });

  it("does not count time away after the shift as overtime", () => {
    // Out at 18:00 for two hours, back for 20:00 to 22:00: two hours of overtime, not four.
    const d = day("2026-12-01", ["2026-12-01 09:00", "2026-12-01 18:00", "2026-12-01 20:00", "2026-12-01 22:00"], "2026-12-02 10:00", { deductTimeAway: true });
    expect(d).toMatchObject({ workedMinutes: 660, awayMinutes: 120, overtimeMinutes: 120 });
  });

  it("keeps every punch while the person is back in, and counts the time away so far", () => {
    // 14:00 in, 15:00 out, 15:30 back: the 15:00 punch must still be there.
    const d = day("2026-12-01", ["2026-12-01 14:00", "2026-12-01 15:00", "2026-12-01 15:30"], "2026-12-01 15:31", { deductTimeAway: true });
    expect(d.stillIn).toBe(true);
    expect(d.punches.map((p) => p.at)).toEqual(["2026-12-01 14:00", "2026-12-01 15:00", "2026-12-01 15:30"].map((p) => at(p).toISOString()));
    expect(d.awayMinutes).toBe(30);
    // Worked so far: 14:00 to 15:00, and 15:30 until now (15:31).
    expect(d.workedMinutes).toBe(61);
  });

  it("counts worked time up to now while the person is in", () => {
    const d = day("2026-12-01", ["2026-12-01 09:00"], "2026-12-01 13:30");
    expect(d).toMatchObject({ stillIn: true, workedMinutes: 270, out: null });
    // Out for lunch and back: without deducting, the hour away still counts.
    const kept = day("2026-12-01", ["2026-12-01 09:00", "2026-12-01 13:00", "2026-12-01 14:00"], "2026-12-01 15:00");
    expect(kept.workedMinutes).toBe(360);
    const deducted = day("2026-12-01", ["2026-12-01 09:00", "2026-12-01 13:00", "2026-12-01 14:00"], "2026-12-01 15:00", { deductTimeAway: true });
    expect(deducted.workedMinutes).toBe(300);
  });
});

describe("night shifts", () => {
  it("puts both halves of a 22:00–06:00 shift on the day it started", () => {
    const d = day("2026-12-01", ["2026-12-01 21:50", "2026-12-02 06:05"], "2026-12-02 12:00", { shift: NIGHT });
    expect(d).toMatchObject({ status: "present", workedMinutes: 495, late: false });
    expect(d.expectedOut).toBe(at("2026-12-02 06:00").toISOString());
  });

  it("is late after 22:15 and still in overnight", () => {
    const d = day("2026-12-01", ["2026-12-01 22:30"], "2026-12-02 02:00", { shift: NIGHT });
    expect(d).toMatchObject({ late: true, lateMinutes: 30, stillIn: true });
  });
});

describe("days off", () => {
  it("is a weekly off day on Friday", () => {
    expect(day("2026-12-04", [], "2026-12-05 12:00").status).toBe("off");
  });

  it("counts all work on a day off as overtime", () => {
    const d = day("2026-12-04", ["2026-12-04 10:00", "2026-12-04 14:10"], "2026-12-05 12:00");
    expect(d).toMatchObject({ status: "worked_off", late: false, overtimeMinutes: 240 });
  });

  it("is a holiday, unless the roster says to work", () => {
    expect(day("2026-12-16", [], "2026-12-17 12:00", { holidayName: "Victory Day" })).toMatchObject({ status: "holiday", holidayName: "Victory Day" });
    expect(day("2026-12-16", [], "2026-12-17 12:00", { holidayName: "Victory Day", roster: GENERAL })).toMatchObject({ status: "absent", rostered: true });
  });

  it("follows a roster day off and a roster shift", () => {
    expect(day("2026-12-01", [], "2026-12-02 12:00", { roster: null }).status).toBe("off");
    expect(day("2026-12-04", ["2026-12-04 22:00", "2026-12-05 06:00"], "2026-12-05 12:00", { roster: NIGHT })).toMatchObject({ status: "present", shiftName: "Night" });
  });

  it("ignores days before joining or after leaving", () => {
    expect(day("2026-12-01", ["2026-12-01 09:00"], "2026-12-02 12:00", { employed: false })).toMatchObject({ status: "not_employed", punches: [] });
  });
});

describe("leave", () => {
  const CL = { requestId: 1, typeId: 1, name: "Casual leave", code: "CL", paid: true, half: null, countsOffDays: false } as const;

  it("shows a working day on leave as leave, not absent", () => {
    const d = day("2026-12-01", [], "2026-12-02 12:00", { leave: CL });
    expect(d).toMatchObject({ status: "leave", missedPunch: false, leave: { code: "CL" } });
  });

  it("does not turn a day off into leave unless the type counts days off", () => {
    expect(day("2026-12-04", [], "2026-12-05 12:00", { leave: CL })).toMatchObject({ status: "off", leave: null });
    expect(day("2026-12-04", [], "2026-12-05 12:00", { leave: { ...CL, countsOffDays: true } })).toMatchObject({ status: "leave" });
  });

  it("excuses the late arrival on a morning half day", () => {
    const morning = day("2026-12-01", ["2026-12-01 13:30", "2026-12-01 18:00"], "2026-12-02 12:00", { leave: { ...CL, half: "first" } });
    expect(morning).toMatchObject({ late: false, status: "present", halfDay: false });
    const afternoon = day("2026-12-01", ["2026-12-01 09:00", "2026-12-01 13:30"], "2026-12-02 12:00", { leave: { ...CL, half: "second" } });
    expect(afternoon).toMatchObject({ earlyLeave: false, status: "present" });
  });

  it("counts leave and half absences in the totals", () => {
    const days = [
      day("2026-12-01", [], "2026-12-05 12:00", { leave: CL }),
      day("2026-12-02", [], "2026-12-05 12:00", { leave: { ...CL, half: "first" } }),
      day("2026-12-03", [], "2026-12-05 12:00", { leave: { ...CL, paid: false, code: "LWP" } }),
    ];
    expect(days.reduce(addToTotals, emptyTotals())).toMatchObject({ leave: 2.5, paidLeave: 1.5, unpaidLeave: 1, absent: 0.5 });
  });
});

describe("totals", () => {
  it("adds up a period", () => {
    const days = [
      day("2026-11-30", ["2026-11-30 09:00", "2026-11-30 19:00"], "2026-12-05 12:00"),
      day("2026-12-01", ["2026-12-01 09:30", "2026-12-01 18:00"], "2026-12-05 12:00"),
      day("2026-12-02", [], "2026-12-05 12:00"),
      day("2026-12-03", ["2026-12-03 09:00"], "2026-12-05 12:00"),
      day("2026-12-04", [], "2026-12-05 12:00"),
    ];
    expect(days.reduce(addToTotals, emptyTotals())).toMatchObject({
      scheduled: 4,
      present: 3,
      late: 1,
      absent: 1,
      off: 1,
      missedPunch: 1,
      lateMinutes: 30,
      overtimeMinutes: 60,
      workedMinutes: 600 + 510,
    });
  });
});
