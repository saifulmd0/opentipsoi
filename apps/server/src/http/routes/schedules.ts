import { and, asc, desc, eq, gte, inArray, lte, ne, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { companyTimeZone, computeAttendance, ruleSetOf } from "../../attendance/service.js";
import { CLOCK, DAY_KEY, dayKeyOf, daysBetween } from "../../attendance/time.js";
import { branches, employees, employeeShifts, holidays, rosterEntries, shiftRuleHistory, shifts, type ShiftRuleSet } from "../../db/schema.js";
import { audit, currentUser, EVERYONE, HttpError, MANAGERS, notFound, requireRole, type AppContext } from "../context.js";

const idParams = z.object({ id: z.coerce.number().int().positive() });
const day = z.string().regex(DAY_KEY, "Use a date like 2026-12-01.");
const clock = z.string().regex(CLOCK, "Use a 24-hour time like 09:00.");
const minutes = (max: number) => z.number().int().min(0).max(max);

const shiftFields = {
  name: z.string().trim().min(1, "Enter a name for the shift.").max(60),
  startTime: clock,
  endTime: clock,
  graceMinutes: minutes(240),
  earlyLeaveGraceMinutes: minutes(240),
  halfDayMinutes: z.number().int().min(30).max(1440).nullable(),
  checkInOpensMinutes: z.number().int().min(30, "Check-in must open at least 30 minutes early.").max(720),
  overtime: z.boolean(),
  overtimeMinimumMinutes: minutes(480),
  overtimeRoundingMinutes: minutes(120),
  weeklyOffDays: z
    .array(z.number().int().min(0).max(6))
    .max(6, "A shift needs at least one working day.")
    .transform((days) => [...new Set(days)].sort()),
  isDefault: z.boolean(),
};
const shiftCreate = z
  .object(shiftFields)
  .partial({ isDefault: true })
  .strict()
  .refine((s) => s.startTime !== s.endTime, "A shift cannot start and end at the same time.");
const shiftPatch = z
  .object({
    ...shiftFields,
    /**
     * The first day the new rules count for. Earlier days keep the rules they had.
     * "all" rewrites every day, for fixing a mistake. Defaults to today.
     */
    applyFrom: z.union([day, z.literal("all")]),
  })
  .partial()
  .strict()
  .refine((s) => !s.startTime || s.startTime !== s.endTime, "A shift cannot start and end at the same time.");

const assignBody = z
  .object({
    from: day,
    employeeIds: z.array(z.number().int().positive()).max(5000).optional(),
    branchId: z.number().int().positive().optional(),
    departmentId: z.number().int().positive().optional(),
    all: z.boolean().optional(),
  })
  .strict()
  .refine((b) => b.all || b.employeeIds?.length || b.branchId || b.departmentId, "Choose who gets this shift.");

const employeeShiftBody = z.object({ shiftId: z.number().int().positive(), from: day }).strict();

const rosterQuery = z.object({
  from: day,
  to: day,
  branchId: z.coerce.number().int().positive().optional(),
  departmentId: z.coerce.number().int().positive().optional(),
});
const rosterBody = z
  .object({
    entries: z
      .array(
        z.object({
          employeeId: z.number().int().positive(),
          date: day,
          /** A shift for that day, null for a day off, "regular" to remove the change. */
          shiftId: z.union([z.number().int().positive(), z.null(), z.literal("regular")]),
        }),
      )
      .min(1)
      .max(2000),
  })
  .strict();

/** A repeating pattern: e.g. 6 days Morning, 6 days Night, 2 days off, from a date. */
const rotationBody = z
  .object({
    employeeIds: z.array(z.number().int().positive()).min(1).max(2000),
    from: day,
    to: day,
    steps: z
      .array(z.object({ shiftId: z.number().int().positive().nullable(), days: z.number().int().min(1).max(60) }))
      .min(1)
      .max(20),
    /** Start each person this many days into the cycle, so a team can be staggered. */
    offsets: z.record(z.string(), z.number().int().min(0).max(1000)).optional(),
  })
  .strict();

const holidayBody = z
  .object({
    from: day,
    to: day.optional(),
    name: z.string().trim().min(1, "Enter the holiday's name.").max(100),
    branchId: z.number().int().positive().nullable().optional(),
  })
  .strict();
const holidayPatch = z.object({ name: z.string().trim().min(1).max(100) }).strict();
const yearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100) });

/**
 * Bangladesh public holidays that fall on the same date every year. Holidays that
 * follow the moon (Eid, Puja, Ashura, Buddha Purnima, Shab-e-Barat and others)
 * change every year and must be added from the government's holiday list.
 */
export const FIXED_NATIONAL_HOLIDAYS: { monthDay: string; name: string }[] = [
  { monthDay: "02-21", name: "Shaheed Day and International Mother Language Day" },
  { monthDay: "03-26", name: "Independence Day" },
  { monthDay: "04-14", name: "Pohela Boishakh (Bengali New Year)" },
  { monthDay: "05-01", name: "May Day" },
  { monthDay: "12-16", name: "Victory Day" },
  { monthDay: "12-25", name: "Christmas Day" },
];

type Tx = Parameters<Parameters<AppContext["db"]["transaction"]>[0]>[0];

/**
 * Before a shift's rules change from `from`, record the rules days before it
 * should keep. "all" forgets every earlier version, so every day uses the new rules.
 */
async function keepEarlierRules(tx: Tx, shiftId: number, current: ShiftRuleSet, from: string | "all") {
  if (from === "all") {
    await tx.delete(shiftRuleHistory).where(eq(shiftRuleHistory.shiftId, shiftId));
    return;
  }
  // Versions that ended on or after `from` overlap the days being changed.
  const later = await tx
    .select()
    .from(shiftRuleHistory)
    .where(and(eq(shiftRuleHistory.shiftId, shiftId), gte(shiftRuleHistory.until, from)))
    .orderBy(asc(shiftRuleHistory.until));
  const [first, ...rest] = later;
  if (rest.length) await tx.delete(shiftRuleHistory).where(inArray(shiftRuleHistory.id, rest.map((r) => r.id)));
  if (first) {
    // The version covering the day before `from` now ends at `from`.
    if (first.until !== from) await tx.update(shiftRuleHistory).set({ until: from }).where(eq(shiftRuleHistory.id, first.id));
  } else {
    await tx.insert(shiftRuleHistory).values({ shiftId, until: from, rules: current });
  }
}

/** Shifts, shift assignments, the roster and the holiday calendar. */
export function registerSchedules(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  async function today() {
    return dayKeyOf(new Date(), await companyTimeZone(db));
  }

  /** How many current employees each shift applies to today. */
  async function peopleByShift(): Promise<Map<number, number>> {
    const date = await today();
    const people = await db
      .select({ id: employees.id })
      .from(employees)
      .where(eq(employees.status, "active"));
    const history = await db
      .select({ employeeId: employeeShifts.employeeId, shiftId: employeeShifts.shiftId })
      .from(employeeShifts)
      .where(lte(employeeShifts.effectiveFrom, date))
      .orderBy(asc(employeeShifts.effectiveFrom));
    const current = new Map<number, number>();
    for (const h of history) current.set(h.employeeId, h.shiftId);
    const [fallback] = await db.select({ id: shifts.id }).from(shifts).where(eq(shifts.isDefault, true));
    const counts = new Map<number, number>();
    for (const p of people) {
      const shiftId = current.get(p.id) ?? fallback?.id;
      if (shiftId) counts.set(shiftId, (counts.get(shiftId) ?? 0) + 1);
    }
    return counts;
  }

  /* ---------------- Shifts ---------------- */

  app.get("/api/shifts", { preHandler: requireRole(EVERYONE) }, async () => {
    const rows = await db.select().from(shifts).orderBy(desc(shifts.isDefault), asc(shifts.name));
    const counts = await peopleByShift();
    return rows.map((s) => ({ ...s, people: counts.get(s.id) ?? 0 }));
  });

  app.post("/api/shifts", { preHandler: requireRole(MANAGERS) }, async (req) => {
    const body = shiftCreate.parse(req.body);
    const row = await db.transaction(async (tx) => {
      if (body.isDefault) await tx.update(shifts).set({ isDefault: false }).where(eq(shifts.isDefault, true));
      const [created] = await tx.insert(shifts).values(body).returning();
      return created!;
    });
    await audit(ctx, currentUser(req), "shift.create", "shift", row.id, body);
    return row;
  });

  app.get("/api/shifts/:id/history", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const { id } = idParams.parse(req.params);
    return db.select().from(shiftRuleHistory).where(eq(shiftRuleHistory.shiftId, id)).orderBy(desc(shiftRuleHistory.until));
  });

  app.patch("/api/shifts/:id", { preHandler: requireRole(MANAGERS) }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { applyFrom, ...body } = shiftPatch.parse(req.body);
    const [existing] = await db.select().from(shifts).where(eq(shifts.id, id));
    if (!existing) throw notFound("Shift");
    if (body.isDefault === false && existing.isDefault) {
      throw new HttpError(400, "Make another shift the default instead. One shift is always the default.");
    }
    const start = body.startTime ?? existing.startTime;
    const end = body.endTime ?? existing.endTime;
    if (start === end) throw new HttpError(400, "A shift cannot start and end at the same time.");
    const before = ruleSetOf(existing);
    const after = ruleSetOf({ ...existing, ...body });
    const rulesChanged = JSON.stringify(before) !== JSON.stringify(after);
    const from = applyFrom ?? (await today());
    const row = await db.transaction(async (tx) => {
      if (body.isDefault) await tx.update(shifts).set({ isDefault: false }).where(and(eq(shifts.isDefault, true), ne(shifts.id, id)));
      if (rulesChanged) await keepEarlierRules(tx, id, before, from);
      const [updated] = await tx
        .update(shifts)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(shifts.id, id))
        .returning();
      return updated!;
    });
    await audit(ctx, currentUser(req), "shift.update", "shift", id, {
      name: row.name,
      ...body,
      ...(rulesChanged ? { applyFrom: from, previous: before } : {}),
    });
    return row;
  });

  app.delete("/api/shifts/:id", { preHandler: requireRole(MANAGERS) }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [existing] = await db.select().from(shifts).where(eq(shifts.id, id));
    if (!existing) throw notFound("Shift");
    if (existing.isDefault) throw new HttpError(400, "The default shift cannot be deleted. Make another shift the default first.");
    const [used] = await db.select({ n: sql<number>`count(*)::int` }).from(employeeShifts).where(eq(employeeShifts.shiftId, id));
    const [rostered] = await db.select({ n: sql<number>`count(*)::int` }).from(rosterEntries).where(eq(rosterEntries.shiftId, id));
    if ((used?.n ?? 0) + (rostered?.n ?? 0) > 0) {
      throw new HttpError(
        409,
        "This shift is part of people's records, so deleting it would change their past attendance. Rename it instead, or keep it unused.",
        "in_use",
      );
    }
    await db.delete(shifts).where(eq(shifts.id, id));
    await audit(ctx, currentUser(req), "shift.delete", "shift", id, { name: existing.name });
    return { ok: true };
  });

  /** Give a shift to many people from a date on. */
  app.post("/api/shifts/:id/assign", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = assignBody.parse(req.body);
    const [shift] = await db.select().from(shifts).where(eq(shifts.id, id));
    if (!shift) throw notFound("Shift");
    const where: SQL[] = [eq(employees.status, "active")];
    if (body.employeeIds?.length) where.push(inArray(employees.id, body.employeeIds));
    if (body.branchId) where.push(eq(employees.branchId, body.branchId));
    if (body.departmentId) where.push(eq(employees.departmentId, body.departmentId));
    const people = await db.select({ id: employees.id }).from(employees).where(and(...where));
    if (people.length > 0) {
      await db
        .insert(employeeShifts)
        .values(people.map((p) => ({ employeeId: p.id, shiftId: id, effectiveFrom: body.from })))
        .onConflictDoUpdate({ target: [employeeShifts.employeeId, employeeShifts.effectiveFrom], set: { shiftId: id } });
    }
    await audit(ctx, currentUser(req), "shift.assign", "shift", id, { name: shift.name, from: body.from, people: people.length });
    return { assigned: people.length };
  });

  /* ---------------- One person's shift history ---------------- */

  app.get("/api/employees/:id/shifts", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const { id } = idParams.parse(req.params);
    const history = await db
      .select({ id: employeeShifts.id, shiftId: employeeShifts.shiftId, from: employeeShifts.effectiveFrom, name: shifts.name, startTime: shifts.startTime, endTime: shifts.endTime })
      .from(employeeShifts)
      .innerJoin(shifts, eq(shifts.id, employeeShifts.shiftId))
      .where(eq(employeeShifts.employeeId, id))
      .orderBy(desc(employeeShifts.effectiveFrom));
    const date = await today();
    const current = history.find((h) => h.from <= date) ?? null;
    const [fallback] = await db.select().from(shifts).where(eq(shifts.isDefault, true));
    return {
      history,
      current: current
        ? { shiftId: current.shiftId, name: current.name, startTime: current.startTime, endTime: current.endTime, from: current.from, isDefault: false }
        : fallback
          ? { shiftId: fallback.id, name: fallback.name, startTime: fallback.startTime, endTime: fallback.endTime, from: null, isDefault: true }
          : null,
    };
  });

  app.post("/api/employees/:id/shifts", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = employeeShiftBody.parse(req.body);
    const [person] = await db.select({ id: employees.id, nameEn: employees.nameEn }).from(employees).where(eq(employees.id, id));
    if (!person) throw notFound("Employee");
    const [shift] = await db.select({ name: shifts.name }).from(shifts).where(eq(shifts.id, body.shiftId));
    if (!shift) throw notFound("Shift");
    const [row] = await db
      .insert(employeeShifts)
      .values({ employeeId: id, shiftId: body.shiftId, effectiveFrom: body.from })
      .onConflictDoUpdate({ target: [employeeShifts.employeeId, employeeShifts.effectiveFrom], set: { shiftId: body.shiftId } })
      .returning();
    await audit(ctx, currentUser(req), "employee.shift", "employee", id, { name: person.nameEn, shift: shift.name, from: body.from });
    return row;
  });

  app.delete("/api/employees/:id/shifts/:assignmentId", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const { id, assignmentId } = z
      .object({ id: z.coerce.number().int().positive(), assignmentId: z.coerce.number().int().positive() })
      .parse(req.params);
    const [row] = await db
      .delete(employeeShifts)
      .where(and(eq(employeeShifts.id, assignmentId), eq(employeeShifts.employeeId, id)))
      .returning();
    if (!row) throw notFound("Shift change");
    await audit(ctx, currentUser(req), "employee.shift_remove", "employee", id, { from: row.effectiveFrom });
    return { ok: true };
  });

  /* ---------------- Roster ---------------- */

  app.get("/api/roster", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const q = rosterQuery.parse(req.query);
    if (q.to < q.from) throw new HttpError(400, "The end date is before the start date.");
    if (daysBetween(q.from, q.to).length > 31) throw new HttpError(400, "Show at most 31 days at a time.");
    const result = await computeAttendance(db, q);
    return {
      dates: daysBetween(q.from, q.to),
      employees: result.employees.map((e) => ({
        id: e.id,
        code: e.code,
        nameEn: e.nameEn,
        nameBn: e.nameBn,
        branch: e.branch,
        department: e.department,
        days: (result.days.get(e.id) ?? []).map((d) => ({
          date: d.date,
          kind: d.kind,
          shiftId: d.shiftId,
          shiftName: d.shiftName,
          rostered: d.rostered,
          holidayName: d.holidayName,
        })),
      })),
    };
  });

  app.put("/api/roster", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const { entries } = rosterBody.parse(req.body);
    await db.transaction(async (tx) => {
      for (const e of entries) {
        if (e.shiftId === "regular") {
          await tx.delete(rosterEntries).where(and(eq(rosterEntries.employeeId, e.employeeId), eq(rosterEntries.date, e.date)));
        } else {
          await tx
            .insert(rosterEntries)
            .values({ employeeId: e.employeeId, date: e.date, shiftId: e.shiftId })
            .onConflictDoUpdate({ target: [rosterEntries.employeeId, rosterEntries.date], set: { shiftId: e.shiftId } });
        }
      }
    });
    await audit(ctx, currentUser(req), "roster.update", "roster", null, { entries: entries.slice(0, 50), count: entries.length });
    return { ok: true, changed: entries.length };
  });

  /** Fill the roster with a repeating pattern. Existing roster days in the range are replaced. */
  app.post("/api/roster/rotation", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const body = rotationBody.parse(req.body);
    if (body.to < body.from) throw new HttpError(400, "The last day is before the first day.");
    const dates = daysBetween(body.from, body.to);
    if (dates.length > 366) throw new HttpError(400, "Fill at most a year at a time.");
    const shiftIds = [...new Set(body.steps.map((s) => s.shiftId).filter((v): v is number => v !== null))];
    if (shiftIds.length) {
      const found = await db.select({ id: shifts.id }).from(shifts).where(inArray(shifts.id, shiftIds));
      if (found.length !== shiftIds.length) throw new HttpError(400, "A shift in the pattern no longer exists.");
    }
    // One cycle, day by day.
    const cycle = body.steps.flatMap((s) => Array.from({ length: s.days }, () => s.shiftId));
    const rows = body.employeeIds.flatMap((employeeId) => {
      const offset = body.offsets?.[String(employeeId)] ?? 0;
      return dates.map((date, i) => ({ employeeId, date, shiftId: cycle[(i + offset) % cycle.length]! }));
    });
    await db.transaction(async (tx) => {
      for (let i = 0; i < rows.length; i += 1000) {
        const chunk = rows.slice(i, i + 1000);
        await tx
          .insert(rosterEntries)
          .values(chunk)
          .onConflictDoUpdate({ target: [rosterEntries.employeeId, rosterEntries.date], set: { shiftId: sql`excluded.shift_id` } });
      }
    });
    await audit(ctx, currentUser(req), "roster.rotation", "roster", null, {
      people: body.employeeIds.length,
      from: body.from,
      to: body.to,
      cycleDays: cycle.length,
    });
    return { filled: rows.length, cycleDays: cycle.length };
  });

  /** Remove roster changes in a range, back to everyone's regular shift. */
  app.post("/api/roster/clear", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const body = z.object({ employeeIds: z.array(z.number().int().positive()).min(1).max(2000), from: day, to: day }).strict().parse(req.body);
    const removed = await db
      .delete(rosterEntries)
      .where(and(inArray(rosterEntries.employeeId, body.employeeIds), gte(rosterEntries.date, body.from), lte(rosterEntries.date, body.to)))
      .returning({ id: rosterEntries.employeeId });
    await audit(ctx, currentUser(req), "roster.clear", "roster", null, { people: body.employeeIds.length, from: body.from, to: body.to });
    return { removed: removed.length };
  });

  /* ---------------- Holidays ---------------- */

  app.get("/api/holidays", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const { year } = yearQuery.parse(req.query);
    return db
      .select({ id: holidays.id, date: holidays.date, name: holidays.name, branchId: holidays.branchId, branch: branches.name })
      .from(holidays)
      .leftJoin(branches, eq(branches.id, holidays.branchId))
      .where(and(gte(holidays.date, `${year}-01-01`), lte(holidays.date, `${year}-12-31`)))
      .orderBy(asc(holidays.date), asc(holidays.name));
  });

  app.post("/api/holidays", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const body = holidayBody.parse(req.body);
    const to = body.to ?? body.from;
    if (to < body.from) throw new HttpError(400, "The last day is before the first day.");
    const dates = daysBetween(body.from, to);
    if (dates.length > 31) throw new HttpError(400, "Add at most 31 days at a time.");
    const rows = await db
      .insert(holidays)
      .values(dates.map((date) => ({ date, name: body.name, branchId: body.branchId ?? null })))
      .onConflictDoNothing()
      .returning();
    await audit(ctx, currentUser(req), "holiday.create", "holiday", rows[0]?.id ?? null, { ...body, added: rows.length });
    return { added: rows.length, skipped: dates.length - rows.length };
  });

  app.post("/api/holidays/national", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const { year } = yearQuery.parse(req.body);
    const rows = await db
      .insert(holidays)
      .values(FIXED_NATIONAL_HOLIDAYS.map((h) => ({ date: `${year}-${h.monthDay}`, name: h.name, branchId: null })))
      .onConflictDoNothing()
      .returning();
    await audit(ctx, currentUser(req), "holiday.national", "holiday", null, { year, added: rows.length });
    return { added: rows.length, skipped: FIXED_NATIONAL_HOLIDAYS.length - rows.length };
  });

  app.patch("/api/holidays/:id", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = holidayPatch.parse(req.body);
    const [row] = await db.update(holidays).set(body).where(eq(holidays.id, id)).returning();
    if (!row) throw notFound("Holiday");
    await audit(ctx, currentUser(req), "holiday.update", "holiday", id, { date: row.date, ...body });
    return row;
  });

  app.delete("/api/holidays/:id", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await db.delete(holidays).where(eq(holidays.id, id)).returning();
    if (!row) throw notFound("Holiday");
    await audit(ctx, currentUser(req), "holiday.delete", "holiday", id, { date: row.date, name: row.name });
    return { ok: true };
  });
}
