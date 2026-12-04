import { and, asc, desc, eq, gte, lte, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { companyTimeZone, employeesInPeriod } from "../../attendance/service.js";
import { DAY_KEY, dayKeyOf } from "../../attendance/time.js";
import { ACCRUALS, employees, GENDERS, HALF_DAY_PARTS, leaveAdjustments, leaveRequests, leaveTypes } from "../../db/schema.js";
import { checkLeaveRequest, leaveBalances, personDates } from "../../leave/service.js";
import type { AuthUser } from "../../auth/sessions.js";
import { notify } from "../../notify/service.js";
import { audit, currentUser, EVERYONE, HttpError, MANAGERS, notFound, requireRole, type AppContext } from "../context.js";

const idParams = z.object({ id: z.coerce.number().int().positive() });
const day = z.string().regex(DAY_KEY, "Use a date like 2026-12-01.");
const halfDays = (max: number) =>
  z
    .number()
    .min(0)
    .max(max)
    .refine((n) => Number.isInteger(n * 2), "Use whole or half days.");

const typeFields = {
  name: z.string().trim().min(1, "Enter a name.").max(60),
  code: z.string().trim().min(1, "Enter a short code.").max(8),
  paid: z.boolean(),
  accrual: z.enum(ACCRUALS),
  daysPerYear: halfDays(366),
  workedDaysPerDay: z.number().int().min(1).max(365).nullable(),
  eligibleAfterDays: z.number().int().min(0).max(3650),
  carryForwardMax: halfDays(366),
  maxBalance: halfDays(999).nullable(),
  maxPerRequest: halfDays(999).nullable(),
  countsOffDays: z.boolean(),
  allowHalfDay: z.boolean(),
  encashable: z.boolean(),
  gender: z.enum(GENDERS).nullable(),
  allowNegative: z.boolean(),
  active: z.boolean(),
  sortOrder: z.number().int().min(0).max(1000),
};
const typeCreate = z
  .object(typeFields)
  .partial()
  .required({ name: true, code: true })
  .strict()
  .refine((t) => t.accrual !== "per_worked_days" || t.workedDaysPerDay, "Say how many days worked earn one day of leave.");
const typePatch = z.object(typeFields).partial().strict();

export const requestBody = z
  .object({
    leaveTypeId: z.number().int().positive(),
    from: day,
    to: day.optional(),
    halfDay: z.enum(HALF_DAY_PARTS).nullable().optional(),
    reason: z.string().trim().max(1000).optional(),
  })
  .strict();
const staffRequestBody = requestBody.extend({ employeeId: z.number().int().positive() });

const listQuery = z.object({
  status: z.enum(["pending", "approved", "rejected", "cancelled", "all"]).default("all"),
  employeeId: z.coerce.number().int().positive().optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  from: day.optional(),
  to: day.optional(),
});
const balanceQuery = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  employeeId: z.coerce.number().int().positive().optional(),
  branchId: z.coerce.number().int().positive().optional(),
  departmentId: z.coerce.number().int().positive().optional(),
});
const decisionBody = z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() }).strict();
const cancelBody = z.object({ note: z.string().trim().max(500).optional() }).strict();
const adjustmentBody = z
  .object({
    employeeId: z.number().int().positive(),
    leaveTypeId: z.number().int().positive(),
    year: z.number().int().min(2000).max(2100),
    days: z
      .number()
      .min(-999)
      .max(999)
      .refine((n) => n !== 0 && Number.isInteger(n * 2), "Use whole or half days, not zero."),
    note: z.string().trim().min(3, "Say why, e.g. opening balance from the old system.").max(300),
  })
  .strict();

/** Columns shown for a leave request, with who it is for and the type's name. */
export const requestColumns = {
  id: leaveRequests.id,
  employeeId: leaveRequests.employeeId,
  employeeName: employees.nameEn,
  employeeCode: employees.code,
  leaveTypeId: leaveRequests.leaveTypeId,
  typeName: leaveTypes.name,
  typeCode: leaveTypes.code,
  paid: leaveTypes.paid,
  from: leaveRequests.fromDate,
  to: leaveRequests.toDate,
  halfDay: leaveRequests.halfDay,
  days: leaveRequests.days,
  reason: leaveRequests.reason,
  status: leaveRequests.status,
  needsManager: leaveRequests.needsManager,
  requestedBy: leaveRequests.requestedBy,
  requestedByName: leaveRequests.requestedByName,
  requestedAt: leaveRequests.requestedAt,
  managerByName: leaveRequests.managerByName,
  managerAt: leaveRequests.managerAt,
  decidedByName: leaveRequests.decidedByName,
  decidedAt: leaveRequests.decidedAt,
  decisionNote: leaveRequests.decisionNote,
};

export function selectRequests(ctx: AppContext) {
  return ctx.db
    .select(requestColumns)
    .from(leaveRequests)
    .innerJoin(employees, eq(employees.id, leaveRequests.employeeId))
    .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId));
}

export async function companyToday(ctx: AppContext) {
  return dayKeyOf(new Date(), await companyTimeZone(ctx.db));
}

/** Save a request after checking it. Staff requests are approved at once. */
export async function createLeaveRequest(
  ctx: AppContext,
  user: AuthUser,
  input: z.infer<typeof staffRequestBody>,
  mode: { approved: boolean; needsManager: boolean },
) {
  const [type] = await ctx.db.select().from(leaveTypes).where(eq(leaveTypes.id, input.leaveTypeId));
  if (!type) throw notFound("Leave type");
  const to = input.to ?? input.from;
  const half = input.halfDay ?? null;
  const check = await checkLeaveRequest(ctx.db, { employeeId: input.employeeId, type, from: input.from, to, half, today: await companyToday(ctx) });
  if (check.problems.length) throw new HttpError(400, check.problems.join(" "), "leave_refused");
  const now = new Date();
  const [row] = await ctx.db
    .insert(leaveRequests)
    .values({
      employeeId: input.employeeId,
      leaveTypeId: type.id,
      fromDate: input.from,
      toDate: to,
      halfDay: half,
      days: check.days,
      reason: input.reason ?? "",
      status: mode.approved ? "approved" : "pending",
      needsManager: mode.needsManager,
      requestedBy: user.isApiKey ? null : user.id,
      requestedByName: user.name,
      ...(mode.approved ? { decidedBy: user.isApiKey ? null : user.id, decidedByName: user.name, decidedAt: now } : {}),
    })
    .returning();
  await audit(ctx, user, "leave.request", "leave_request", row!.id, {
    employeeId: input.employeeId,
    type: type.name,
    from: input.from,
    to,
    halfDay: half,
    days: check.days,
    status: row!.status,
  });
  void ctx.integrations?.emitLeave(row!.status === "approved" ? "leave.approved" : "leave.requested", row!.id);
  return row!;
}

/** Leave types, balances, requests and approvals. */
export function registerLeave(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const staff = { preHandler: requireRole(EVERYONE) };
  const managers = { preHandler: requireRole(MANAGERS) };

  /* ---------------- Types ---------------- */

  app.get("/api/leave/types", staff, async () => {
    const rows = await db.select().from(leaveTypes).orderBy(asc(leaveTypes.sortOrder), asc(leaveTypes.id));
    const used = await db
      .select({ id: leaveRequests.leaveTypeId, n: sql<number>`count(*)::int` })
      .from(leaveRequests)
      .groupBy(leaveRequests.leaveTypeId);
    const counts = new Map(used.map((u) => [u.id, u.n]));
    return rows.map((r) => ({ ...r, requests: counts.get(r.id) ?? 0 }));
  });

  app.post("/api/leave/types", managers, async (req) => {
    const body = typeCreate.parse(req.body);
    const [row] = await db.insert(leaveTypes).values(body).returning();
    await audit(ctx, currentUser(req), "leave_type.create", "leave_type", row!.id, body);
    return row;
  });

  app.patch("/api/leave/types/:id", managers, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = typePatch.parse(req.body);
    const [existing] = await db.select().from(leaveTypes).where(eq(leaveTypes.id, id));
    if (!existing) throw notFound("Leave type");
    const merged = { ...existing, ...body };
    if (merged.accrual === "per_worked_days" && !merged.workedDaysPerDay) throw new HttpError(400, "Say how many days worked earn one day of leave.");
    const [row] = await db.update(leaveTypes).set(body).where(eq(leaveTypes.id, id)).returning();
    await audit(ctx, currentUser(req), "leave_type.update", "leave_type", id, { name: row!.name, ...body });
    return row;
  });

  app.delete("/api/leave/types/:id", managers, async (req) => {
    const { id } = idParams.parse(req.params);
    const [existing] = await db.select().from(leaveTypes).where(eq(leaveTypes.id, id));
    if (!existing) throw notFound("Leave type");
    const [used] = await db.select({ n: sql<number>`count(*)::int` }).from(leaveRequests).where(eq(leaveRequests.leaveTypeId, id));
    if ((used?.n ?? 0) > 0) throw new HttpError(409, "People have taken this leave, so it stays in their records. Switch it off instead.", "in_use");
    await db.delete(leaveTypes).where(eq(leaveTypes.id, id));
    await audit(ctx, currentUser(req), "leave_type.delete", "leave_type", id, { name: existing.name });
    return { ok: true };
  });

  /* ---------------- Balances ---------------- */

  app.get("/api/leave/balances", staff, async (req) => {
    const q = balanceQuery.parse(req.query);
    const today = await companyToday(ctx);
    const year = q.year ?? Number(today.slice(0, 4));
    const asOf = year === Number(today.slice(0, 4)) ? today : `${year}-12-31`;
    const people = await employeesInPeriod(db, {
      from: `${year}-01-01`,
      to: `${year}-12-31`,
      employeeIds: q.employeeId ? [q.employeeId] : undefined,
      branchId: q.branchId,
      departmentId: q.departmentId,
    });
    const types = await db.select().from(leaveTypes).where(eq(leaveTypes.active, true)).orderBy(asc(leaveTypes.sortOrder), asc(leaveTypes.id));
    const balances = await leaveBalances(db, await personDates(db, people.map((p) => p.id)), year, asOf, { types });
    return {
      year,
      asOf,
      types,
      rows: people.map((p) => ({ employee: p, balances: balances.get(p.id) ?? [] })),
    };
  });

  /* ---------------- Requests ---------------- */

  app.get("/api/leave/requests", staff, async (req) => {
    const q = listQuery.parse(req.query);
    const where: SQL[] = [];
    if (q.status !== "all") where.push(eq(leaveRequests.status, q.status));
    if (q.employeeId) where.push(eq(leaveRequests.employeeId, q.employeeId));
    if (q.year) where.push(and(gte(leaveRequests.toDate, `${q.year}-01-01`), lte(leaveRequests.fromDate, `${q.year}-12-31`))!);
    if (q.from) where.push(gte(leaveRequests.toDate, q.from));
    if (q.to) where.push(lte(leaveRequests.fromDate, q.to));
    return selectRequests(ctx)
      .where(and(...where))
      .orderBy(q.status === "pending" ? asc(leaveRequests.fromDate) : desc(leaveRequests.fromDate), desc(leaveRequests.id))
      .limit(500);
  });

  /** How many days a request would take and whether it is allowed, without saving it. */
  app.post("/api/leave/preview", staff, async (req) => {
    const body = staffRequestBody.parse(req.body);
    const [type] = await db.select().from(leaveTypes).where(eq(leaveTypes.id, body.leaveTypeId));
    if (!type) throw notFound("Leave type");
    return checkLeaveRequest(db, {
      employeeId: body.employeeId,
      type,
      from: body.from,
      to: body.to ?? body.from,
      half: body.halfDay ?? null,
      today: await companyToday(ctx),
    });
  });

  /** Leave recorded by staff is approved straight away. */
  app.post("/api/leave/requests", staff, async (req) => {
    const body = staffRequestBody.parse(req.body);
    const row = await createLeaveRequest(ctx, currentUser(req), body, { approved: true, needsManager: false });
    return (await selectRequests(ctx).where(eq(leaveRequests.id, row.id)))[0];
  });

  app.post("/api/leave/requests/:id/decision", staff, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = decisionBody.parse(req.body);
    await decideLeaveRequest(ctx, currentUser(req), id, body.approve ? "approved" : "rejected", body.note);
    return (await selectRequests(ctx).where(eq(leaveRequests.id, id)))[0];
  });

  app.post("/api/leave/requests/:id/cancel", staff, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = cancelBody.parse(req.body);
    await decideLeaveRequest(ctx, currentUser(req), id, "cancelled", body.note);
    return (await selectRequests(ctx).where(eq(leaveRequests.id, id)))[0];
  });

  /* ---------------- Opening balances and corrections ---------------- */

  app.get("/api/leave/adjustments", staff, async (req) => {
    const q = z.object({ employeeId: z.coerce.number().int().positive().optional(), year: z.coerce.number().int().optional() }).parse(req.query);
    const where: SQL[] = [];
    if (q.employeeId) where.push(eq(leaveAdjustments.employeeId, q.employeeId));
    if (q.year) where.push(eq(leaveAdjustments.year, q.year));
    return db
      .select({
        id: leaveAdjustments.id,
        employeeId: leaveAdjustments.employeeId,
        employeeName: employees.nameEn,
        leaveTypeId: leaveAdjustments.leaveTypeId,
        typeName: leaveTypes.name,
        year: leaveAdjustments.year,
        days: leaveAdjustments.days,
        note: leaveAdjustments.note,
        createdBy: leaveAdjustments.createdBy,
        createdAt: leaveAdjustments.createdAt,
      })
      .from(leaveAdjustments)
      .innerJoin(employees, eq(employees.id, leaveAdjustments.employeeId))
      .innerJoin(leaveTypes, eq(leaveTypes.id, leaveAdjustments.leaveTypeId))
      .where(and(...where))
      .orderBy(desc(leaveAdjustments.createdAt))
      .limit(500);
  });

  app.post("/api/leave/adjustments", staff, async (req) => {
    const body = adjustmentBody.parse(req.body);
    const me = currentUser(req);
    const [row] = await db.insert(leaveAdjustments).values({ ...body, createdBy: me.name }).returning();
    await audit(ctx, me, "leave.adjust", "leave_adjustment", row!.id, body);
    return row;
  });

  app.delete("/api/leave/adjustments/:id", managers, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await db.delete(leaveAdjustments).where(eq(leaveAdjustments.id, id)).returning();
    if (!row) throw notFound("Adjustment");
    await audit(ctx, currentUser(req), "leave.adjust_delete", "leave_adjustment", id, { employeeId: row.employeeId, days: row.days, note: row.note });
    return { ok: true };
  });

  /** Who is on leave on a day (for the Today page). */
  app.get("/api/leave/on", staff, async (req) => {
    const q = z.object({ date: day.optional() }).parse(req.query);
    const date = q.date ?? (await companyToday(ctx));
    return selectRequests(ctx)
      .where(and(eq(leaveRequests.status, "approved"), lte(leaveRequests.fromDate, date), gte(leaveRequests.toDate, date)))
      .orderBy(asc(employees.nameEn));
  });
}

/**
 * HR's decision on a request: approve or reject one that waits, or cancel one that waits
 * or was approved. Approving checks the balance again. Tells the employee and other software.
 */
export async function decideLeaveRequest(ctx: AppContext, me: AuthUser, id: number, status: "approved" | "rejected" | "cancelled", note?: string) {
  const [existing] = await ctx.db.select().from(leaveRequests).where(eq(leaveRequests.id, id));
  if (!existing) throw notFound("Leave request");
  const allowed = status === "cancelled" ? ["pending", "approved"] : ["pending"];
  if (!allowed.includes(existing.status)) throw new HttpError(409, `This request is already ${existing.status}.`, "decided");
  if (status === "approved") {
    const [type] = await ctx.db.select().from(leaveTypes).where(eq(leaveTypes.id, existing.leaveTypeId));
    const check = await checkLeaveRequest(ctx.db, {
      employeeId: existing.employeeId,
      type: type!,
      from: existing.fromDate,
      to: existing.toDate,
      half: existing.halfDay,
      today: await companyToday(ctx),
      exceptId: id,
    });
    if (check.problems.length) throw new HttpError(400, `It cannot be approved: ${check.problems.join(" ")}`, "leave_refused");
  }
  await decide(ctx, me, id, status, note);
  if (status !== "cancelled") void notify(ctx, { type: "leave_decided", requestId: id });
}

/** Approve, reject or cancel, recording who did it. */
export async function decide(ctx: AppContext, me: AuthUser, id: number, status: "approved" | "rejected" | "cancelled", note?: string) {
  await ctx.db
    .update(leaveRequests)
    .set({ status, decidedBy: me.isApiKey ? null : me.id, decidedByName: me.name, decidedAt: new Date(), decisionNote: note || null })
    .where(eq(leaveRequests.id, id));
  void ctx.integrations?.emitLeave(status === "approved" ? "leave.approved" : status === "rejected" ? "leave.rejected" : "leave.cancelled", id);
  await audit(ctx, me, `leave.${status === "approved" ? "approve" : status === "rejected" ? "reject" : "cancel"}`, "leave_request", id, note ? { note } : undefined);
}

