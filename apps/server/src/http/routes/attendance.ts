import { and, desc, eq, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { addToTotals, emptyTotals, type DayResult } from "../../attendance/engine.js";
import { companyTimeZone, computeAttendance } from "../../attendance/service.js";
import { CLOCK, DAY_KEY, dayKeyOf, monthRange, parseClock, zonedTime } from "../../attendance/time.js";
import { attendanceCorrections, CORRECTION_STATUSES, employees } from "../../db/schema.js";
import { audit, currentUser, EVERYONE, HttpError, MANAGERS, notFound, requireRole, type AppContext } from "../context.js";

const day = z.string().regex(DAY_KEY, "Use a date like 2026-12-01.");
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-12.");
const scope = {
  branchId: z.coerce.number().int().positive().optional(),
  departmentId: z.coerce.number().int().positive().optional(),
};
const dayQuery = z.object({ date: day, ...scope });
const monthQuery = z.object({ month, ...scope });
const idParams = z.object({ id: z.coerce.number().int().positive() });

const correctionsQuery = z.object({
  status: z.enum([...CORRECTION_STATUSES, "all"]).default("pending"),
  employeeId: z.coerce.number().int().positive().optional(),
});
const correctionBody = z
  .object({
    employeeId: z.number().int().positive(),
    date: day,
    time: z.string().regex(CLOCK, "Use a 24-hour time like 09:05."),
    reason: z.string().trim().min(3, "Say why this punch is being added.").max(500),
  })
  .strict();
const decisionBody = z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() }).strict();

/** Counts for one day, used by the daily report and the Today page. */
export function dayCounts(days: DayResult[]) {
  const c = { employed: 0, present: 0, late: 0, absent: 0, notInYet: 0, off: 0, workedOff: 0, missedPunch: 0, halfDay: 0, earlyLeave: 0, stillIn: 0, onLeave: 0 };
  for (const d of days) {
    if (d.kind === "not_employed") continue;
    c.employed++;
    if (d.status === "present" || d.status === "late" || d.status === "half_day") c.present++;
    if (d.late) c.late++;
    if (d.status === "absent") c.absent++;
    if (d.status === "not_in_yet" || d.status === "upcoming") c.notInYet++;
    if (d.status === "off" || d.status === "holiday") c.off++;
    if (d.status === "worked_off") c.workedOff++;
    if (d.missedPunch) c.missedPunch++;
    if (d.halfDay) c.halfDay++;
    if (d.earlyLeave) c.earlyLeave++;
    if (d.stillIn) c.stillIn++;
    if (d.status === "leave") c.onLeave++;
  }
  return c;
}

/** A hand-added or portal punch, as other software sees it. */
export async function correctionOut(ctx: Pick<AppContext, "db">, id: number) {
  const [r] = await ctx.db
    .select({ c: attendanceCorrections, code: employees.code, name: employees.nameEn })
    .from(attendanceCorrections)
    .innerJoin(employees, eq(employees.id, attendanceCorrections.employeeId))
    .where(eq(attendanceCorrections.id, id));
  if (!r) return null;
  const c = r.c;
  return {
    id: c.id,
    employee: { id: c.employeeId, code: r.code, name: r.name },
    at: c.at.toISOString(),
    reason: c.reason,
    status: c.status,
    source: c.source,
    location: c.latitude !== null && c.longitude !== null ? { latitude: c.latitude, longitude: c.longitude, accuracy_meters: c.accuracyMeters } : null,
    requested_by: c.requestedByName,
    requested_at: c.requestedAt.toISOString(),
    decided_by: c.decidedByName,
    decided_at: c.decidedAt?.toISOString() ?? null,
    decision_note: c.decisionNote,
  };
}

export async function emitCorrection(ctx: AppContext, type: "correction.created" | "correction.decided", id: number) {
  if (!ctx.integrations || !(await ctx.integrations.enabled())) return;
  const row = await correctionOut(ctx, id).catch(() => null);
  if (row) await ctx.integrations.emit(type, row);
}

/** Daily attendance, monthly summaries, job cards and hand-added punches. */
export function registerAttendance(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  app.get("/api/attendance/day", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const q = dayQuery.parse(req.query);
    const result = await computeAttendance(db, { from: q.date, to: q.date, branchId: q.branchId, departmentId: q.departmentId });
    const rows = result.employees
      .map((employee) => ({ employee, day: result.days.get(employee.id)![0]! }))
      .filter((r) => r.day.kind !== "not_employed");
    return { date: q.date, timeZone: result.timeZone, counts: dayCounts(rows.map((r) => r.day)), rows };
  });

  app.get("/api/attendance/month", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const q = monthQuery.parse(req.query);
    const { from, to } = monthRange(q.month);
    const result = await computeAttendance(db, { from, to, branchId: q.branchId, departmentId: q.departmentId });
    const rows = result.employees.map((employee) => ({
      employee,
      totals: (result.days.get(employee.id) ?? []).reduce(addToTotals, emptyTotals()),
    }));
    return { month: q.month, from, to, today: dayKeyOf(new Date(), result.timeZone), rows };
  });

  /** One person's month, day by day: the job card. */
  app.get("/api/attendance/employees/:id", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const { id } = idParams.parse(req.params);
    const q = z.object({ month }).parse(req.query);
    const { from, to } = monthRange(q.month);
    const result = await computeAttendance(db, { from, to, employeeIds: [id] });
    const employee = result.employees[0];
    if (!employee) {
      const [exists] = await db.select({ id: employees.id }).from(employees).where(eq(employees.id, id));
      if (!exists) throw notFound("Employee");
      throw new HttpError(404, "This person did not work here during that month.", "not_employed");
    }
    const days = result.days.get(id) ?? [];
    return { month: q.month, from, to, timeZone: result.timeZone, employee, days, totals: days.reduce(addToTotals, emptyTotals()) };
  });

  /* ---------------- Corrections: punches added by hand ---------------- */

  app.get("/api/corrections", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const q = correctionsQuery.parse(req.query);
    const where: SQL[] = [];
    if (q.status !== "all") where.push(eq(attendanceCorrections.status, q.status));
    if (q.employeeId) where.push(eq(attendanceCorrections.employeeId, q.employeeId));
    return db
      .select({
        id: attendanceCorrections.id,
        employeeId: attendanceCorrections.employeeId,
        employeeName: employees.nameEn,
        employeeNameBn: employees.nameBn,
        employeeCode: employees.code,
        at: attendanceCorrections.at,
        reason: attendanceCorrections.reason,
        status: attendanceCorrections.status,
        requestedBy: attendanceCorrections.requestedBy,
        requestedByName: attendanceCorrections.requestedByName,
        requestedAt: attendanceCorrections.requestedAt,
        decidedByName: attendanceCorrections.decidedByName,
        decidedAt: attendanceCorrections.decidedAt,
        decisionNote: attendanceCorrections.decisionNote,
        source: attendanceCorrections.source,
        latitude: attendanceCorrections.latitude,
        longitude: attendanceCorrections.longitude,
        accuracyMeters: attendanceCorrections.accuracyMeters,
        ip: attendanceCorrections.ip,
      })
      .from(attendanceCorrections)
      .innerJoin(employees, eq(employees.id, attendanceCorrections.employeeId))
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(attendanceCorrections.requestedAt))
      .limit(500);
  });

  app.post("/api/corrections", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const user = currentUser(req);
    const body = correctionBody.parse(req.body);
    const [person] = await db.select({ id: employees.id, nameEn: employees.nameEn }).from(employees).where(eq(employees.id, body.employeeId));
    if (!person) throw notFound("Employee");
    const at = zonedTime(body.date, parseClock(body.time), await companyTimeZone(db));
    if (at.getTime() > Date.now() + 5 * 60_000) throw new HttpError(400, "A punch cannot be added for a time that has not come yet.");
    // Owners and admins approve their own entries; HR entries wait for one of them.
    const approver = MANAGERS.includes(user.role);
    const name = user.isApiKey ? "API key" : user.name;
    const [row] = await db
      .insert(attendanceCorrections)
      .values({
        employeeId: body.employeeId,
        at,
        reason: body.reason,
        status: approver ? "approved" : "pending",
        requestedBy: user.isApiKey ? null : user.id,
        requestedByName: name,
        ...(approver ? { decidedBy: user.isApiKey ? null : user.id, decidedByName: name, decidedAt: new Date() } : {}),
      })
      .returning();
    await audit(ctx, user, "correction.create", "correction", row!.id, {
      employee: person.nameEn,
      at: at.toISOString(),
      reason: body.reason,
      status: row!.status,
    });
    void emitCorrection(ctx, "correction.created", row!.id);
    return row;
  });

  app.post("/api/corrections/:id/decision", { preHandler: requireRole(MANAGERS) }, async (req) => {
    const user = currentUser(req);
    const { id } = idParams.parse(req.params);
    const body = decisionBody.parse(req.body);
    const [row] = await db
      .update(attendanceCorrections)
      .set({
        status: body.approve ? "approved" : "rejected",
        decidedBy: user.isApiKey ? null : user.id,
        decidedByName: user.isApiKey ? "API key" : user.name,
        decidedAt: new Date(),
        decisionNote: body.note || null,
      })
      .where(and(eq(attendanceCorrections.id, id), eq(attendanceCorrections.status, "pending")))
      .returning();
    if (!row) throw new HttpError(409, "This request was already decided or removed.", "decided");
    await audit(ctx, user, body.approve ? "correction.approve" : "correction.reject", "correction", id, { note: body.note });
    void emitCorrection(ctx, "correction.decided", id);
    return row;
  });

  /** HR can withdraw their own pending entries; owners and admins can remove any. */
  app.delete("/api/corrections/:id", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const user = currentUser(req);
    const { id } = idParams.parse(req.params);
    const [row] = await db.select().from(attendanceCorrections).where(eq(attendanceCorrections.id, id));
    if (!row) throw notFound("Correction");
    const manager = MANAGERS.includes(user.role);
    if (!manager && (row.status !== "pending" || row.requestedBy !== user.id)) {
      throw new HttpError(403, "You can only withdraw your own requests that are still waiting.", "forbidden");
    }
    await db.delete(attendanceCorrections).where(eq(attendanceCorrections.id, id));
    await audit(ctx, user, "correction.delete", "correction", id, { at: row.at.toISOString(), status: row.status });
    return { ok: true };
  });
}
