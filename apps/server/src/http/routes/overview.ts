import { and, asc, desc, eq, gte, inArray, lte } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { addToTotals, emptyTotals } from "../../attendance/engine.js";
import { companyTimeZone, computeAttendance } from "../../attendance/service.js";
import { addDays, dayKeyOf, monthRange } from "../../attendance/time.js";
import { deviceUsers, employees, holidays, leaveRequests, leaveTypes, payrollRuns, payslips } from "../../db/schema.js";
import { getNotificationSettings } from "../../notify/service.js";
import { APP_VERSION } from "../../version.js";
import { currentUser, EVERYONE, MANAGERS, requireRole, type AppContext } from "../context.js";

const previousMonth = (month: string) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

/** Days from `from` (inclusive) until the next yearly `monthDay` (MM-DD), 0 = today. */
function daysUntilYearly(today: string, monthDay: string): number {
  const year = Number(today.slice(0, 4));
  for (const y of [year, year + 1]) {
    // 29 February falls on 28 February in other years.
    let candidate = `${y}-${monthDay}`;
    if (monthDay === "02-29" && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) candidate = `${y}-02-28`;
    if (candidate >= today) return Math.round((Date.parse(candidate) - Date.parse(today)) / 86_400_000);
  }
  return 366;
}

/**
 * GET /api/overview: a short summary of the whole system for the Today page.
 * Payroll is shown to owners and admins; version, backups and alerts to owners.
 */
export function registerOverview(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  app.get("/api/overview", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const role = currentUser(req).role;
    const timeZone = await companyTimeZone(db);
    const today = dayKeyOf(new Date(), timeZone);
    const month = today.slice(0, 7);
    const monthStart = monthRange(month).from;

    /* People */
    const staff = await db
      .select({
        id: employees.id,
        nameEn: employees.nameEn,
        nameBn: employees.nameBn,
        deviceUserId: employees.deviceUserId,
        status: employees.status,
        joinedOn: employees.joinedOn,
        leftOn: employees.leftOn,
        confirmedOn: employees.confirmedOn,
        dateOfBirth: employees.dateOfBirth,
      })
      .from(employees);
    const active = staff.filter((e) => e.status === "active");
    const enrolled = new Map<string, boolean>();
    for (const u of await db
      .select({ userId: deviceUsers.userId, fingers: deviceUsers.fingers, face: deviceUsers.faceEnrolled, card: deviceUsers.card, hasPassword: deviceUsers.hasPassword })
      .from(deviceUsers)) {
      const can = u.fingers.length > 0 || u.face || !!u.card || u.hasPassword;
      enrolled.set(u.userId, (enrolled.get(u.userId) ?? false) || can);
    }
    const linked = new Set(staff.map((e) => e.deviceUserId).filter(Boolean));
    const person = (e: (typeof staff)[number]) => ({ id: e.id, nameEn: e.nameEn, nameBn: e.nameBn });
    const soon = addDays(today, 30);
    const people = {
      active: active.length,
      joinedThisMonth: staff.filter((e) => e.joinedOn && e.joinedOn >= monthStart && e.joinedOn <= today).length,
      leftThisMonth: staff.filter((e) => e.status === "left" && e.leftOn && e.leftOn >= monthStart && e.leftOn <= today).length,
      notOnDevice: active.filter((e) => !e.deviceUserId).length,
      notEnrolled: active.filter((e) => e.deviceUserId && !enrolled.get(e.deviceUserId)).length,
      unlinkedDeviceUsers: [...enrolled.keys()].filter((id) => !linked.has(id)).length,
      probationEnding: active
        .filter((e) => e.confirmedOn && e.confirmedOn >= today && e.confirmedOn <= soon)
        .sort((a, b) => a.confirmedOn!.localeCompare(b.confirmedOn!))
        .slice(0, 5)
        .map((e) => ({ ...person(e), date: e.confirmedOn! })),
      birthdays: active
        .filter((e) => e.dateOfBirth)
        .map((e) => ({ ...person(e), inDays: daysUntilYearly(today, e.dateOfBirth!.slice(5)) }))
        .filter((e) => e.inDays <= 7)
        .sort((a, b) => a.inDays - b.inDays)
        .slice(0, 5),
    };

    /* Attendance over finished days: this month up to yesterday, or last month on the 1st. */
    const yesterday = addDays(today, -1);
    const period = yesterday >= monthStart ? { from: monthStart, to: yesterday, month } : { ...monthRange(previousMonth(month)), month: previousMonth(month) };
    const result = await computeAttendance(db, { from: period.from, to: period.to });
    const totals = emptyTotals();
    for (const list of result.days.values()) for (const d of list) addToTotals(totals, d);
    const due = totals.scheduled - totals.leave;
    const attendance = {
      ...period,
      scheduled: totals.scheduled,
      present: totals.present,
      late: totals.late,
      absent: totals.absent,
      leave: totals.leave,
      missedPunch: totals.missedPunch,
      overtimeMinutes: totals.overtimeMinutes,
      /** Share of working days (leave excluded) that people came in. Null with no working days yet. */
      rate: due > 0 ? Math.round((totals.present / due) * 1000) / 10 : null,
    };

    /* Leave */
    const pendingLeave = await db.select({ id: leaveRequests.id }).from(leaveRequests).where(eq(leaveRequests.status, "pending"));
    const upcoming = await db
      .select({
        id: leaveRequests.id,
        employeeId: employees.id,
        nameEn: employees.nameEn,
        nameBn: employees.nameBn,
        type: leaveTypes.name,
        code: leaveTypes.code,
        from: leaveRequests.fromDate,
        to: leaveRequests.toDate,
        days: leaveRequests.days,
      })
      .from(leaveRequests)
      .innerJoin(employees, eq(employees.id, leaveRequests.employeeId))
      .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
      .where(and(eq(leaveRequests.status, "approved"), gte(leaveRequests.toDate, today), lte(leaveRequests.fromDate, addDays(today, 14))))
      .orderBy(asc(leaveRequests.fromDate))
      .limit(6);

    /* Holidays in the next 60 days */
    const nextHolidays = await db
      .select({ date: holidays.date, name: holidays.name })
      .from(holidays)
      .where(and(gte(holidays.date, today), lte(holidays.date, addDays(today, 60))))
      .orderBy(asc(holidays.date))
      .limit(3);

    /* Payroll: the latest month and whether last month is done. */
    let payroll = null;
    if (MANAGERS.includes(role)) {
      const runs = await db.select().from(payrollRuns).orderBy(desc(payrollRuns.month)).limit(12);
      const latest = runs[0];
      let latestSummary = null;
      if (latest) {
        const slips = await db.select({ net: payslips.net, held: payslips.held }).from(payslips).where(inArray(payslips.runId, [latest.id]));
        latestSummary = {
          id: latest.id,
          month: latest.month,
          status: latest.status,
          people: slips.filter((s) => !s.held).length,
          net: Math.round(slips.filter((s) => !s.held).reduce((sum, s) => sum + s.net, 0) * 100) / 100,
        };
      }
      const last = previousMonth(month);
      payroll = { latest: latestSummary, lastMonth: last, lastMonthStatus: runs.find((r) => r.month === last)?.status ?? "none" };
    }

    /* System, for owners */
    let system = null;
    if (role === "owner") {
      const status = ctx.updater ? await ctx.updater.status().catch(() => null) : null;
      const alerts = await getNotificationSettings(db);
      system = {
        version: APP_VERSION,
        updateAvailable: status?.available[0]?.version ?? null,
        lastBackupAt: status?.backups[0]?.createdAt ?? null,
        nightlyBackups: status?.nightlyBackups ?? false,
        emailAlerts: alerts.emailEnabled,
        smsAlerts: alerts.smsEnabled,
      };
    }

    return {
      today,
      timeZone,
      people,
      attendance,
      leave: { pending: pendingLeave.length, upcoming },
      holidays: nextHolidays,
      payroll,
      system,
    };
  });
}
