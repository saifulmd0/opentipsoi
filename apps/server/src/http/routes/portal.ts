import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { addToTotals, emptyTotals } from "../../attendance/engine.js";
import { computeAttendance, employeesInPeriod } from "../../attendance/service.js";
import { DOUBLE_TAP_MS } from "../../attendance/engine.js";
import { DAY_KEY, monthRange, zonedTime } from "../../attendance/time.js";
import { hashPassword, temporaryPassword } from "../../auth/password.js";
import { deleteUserSessions } from "../../auth/sessions.js";
import { attendanceCorrections, companySettings, departments, designations, employees, leaveRequests, leaveTypes, payrollRuns, payslips, users } from "../../db/schema.js";
import { checkLeaveRequest, leaveBalances, personDates } from "../../leave/service.js";
import { getPayrollSettings } from "../../payroll/service.js";
import { notify } from "../../notify/service.js";
import { audit, currentUser, EVERYONE, HttpError, notFound, requireRole, type AppContext } from "../context.js";
import { portalAddress } from "./auth.js";
import { emitCorrection } from "./attendance.js";
import { companyToday, createLeaveRequest, requestBody, selectRequests } from "./leave.js";

const idParams = z.object({ id: z.coerce.number().int().positive() });
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-12.");

const accountBody = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(200)
      .refine((v) => v === "" || z.string().email().safeParse(v).success, "Enter a valid email address.")
      .optional(),
  })
  .strict();

const profileBody = z
  .object({
    phone: z.string().trim().max(30),
    presentAddress: z.string().trim().max(500),
    emergencyName: z.string().trim().max(100),
    emergencyRelation: z.string().trim().max(50),
    emergencyPhone: z.string().trim().max(30),
  })
  .partial()
  .strict();

/** Where the phone was, if the employee allowed the browser to tell. */
const punchBody = z
  .object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accuracy: z.number().min(0).max(1_000_000),
  })
  .partial()
  .strict();

const empty = (v: string | undefined) => (v === undefined ? undefined : v === "" ? null : v);

/** The signed-in employee's id, for /api/me routes. */
function myEmployeeId(req: FastifyRequest): number {
  const me = currentUser(req);
  if (me.role !== "employee" || !me.employeeId) throw new HttpError(403, "This is for employees' own accounts.", "forbidden");
  return me.employeeId;
}

/** Employee portal accounts (made by staff) and the portal itself (/api/me). */
export function registerPortal(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const staff = { preHandler: requireRole(EVERYONE) };
  const employee = { preHandler: requireRole(["employee"]) };

  /* ---------------- Accounts, managed by staff ---------------- */

  /** Give an employee a portal account with a temporary password, shown once. */
  app.post("/api/employees/:id/account", staff, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = accountBody.parse(req.body ?? {});
    const [emp] = await db.select().from(employees).where(eq(employees.id, id));
    if (!emp) throw notFound("Employee");
    if (emp.status !== "active") throw new HttpError(400, "Only people working here can have a portal account.");
    const email = body.email || emp.email || portalAddress(id);
    const password = temporaryPassword();
    const [row] = await db
      .insert(users)
      .values({ email, name: emp.nameEn, role: "employee", employeeId: id, passwordHash: await hashPassword(password), mustChangePassword: true })
      .returning({ id: users.id, email: users.email });
    await audit(ctx, currentUser(req), "portal.create", "employee", id, { email: email.endsWith(".invalid") ? null : email });
    return { loginWith: email.endsWith(".invalid") ? emp.code : email, employeeCode: emp.code, temporaryPassword: password };
  });

  app.post("/api/employees/:id/account/reset-password", staff, async (req) => {
    const { id } = idParams.parse(req.params);
    const [account] = await db.select().from(users).where(and(eq(users.employeeId, id), eq(users.role, "employee")));
    if (!account) throw notFound("Portal account");
    const password = temporaryPassword();
    await db.update(users).set({ passwordHash: await hashPassword(password), mustChangePassword: true, totpSecret: null, totpLastStep: null }).where(eq(users.id, account.id));
    await deleteUserSessions(db, account.id);
    await audit(ctx, currentUser(req), "portal.reset_password", "employee", id);
    const [emp] = await db.select({ code: employees.code }).from(employees).where(eq(employees.id, id));
    return { loginWith: account.email.endsWith(".invalid") ? emp!.code : account.email, temporaryPassword: password };
  });

  app.patch("/api/employees/:id/account", staff, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ active: z.boolean() }).strict().parse(req.body);
    const [account] = await db.update(users).set(body).where(and(eq(users.employeeId, id), eq(users.role, "employee"))).returning({ id: users.id });
    if (!account) throw notFound("Portal account");
    if (!body.active) await deleteUserSessions(db, account.id);
    await audit(ctx, currentUser(req), body.active ? "portal.enable" : "portal.disable", "employee", id);
    return { ok: true };
  });

  app.delete("/api/employees/:id/account", staff, async (req) => {
    const { id } = idParams.parse(req.params);
    const [account] = await db.delete(users).where(and(eq(users.employeeId, id), eq(users.role, "employee"))).returning({ id: users.id });
    if (!account) throw notFound("Portal account");
    await audit(ctx, currentUser(req), "portal.delete", "employee", id);
    return { ok: true };
  });

  /* ---------------- The portal: the signed-in employee ---------------- */

  /** Who I am, my line manager, and whether people report to me. */
  app.get("/api/me", employee, async (req) => {
    const id = myEmployeeId(req);
    const [me] = await db
      .select({
        id: employees.id,
        code: employees.code,
        nameEn: employees.nameEn,
        nameBn: employees.nameBn,
        phone: employees.phone,
        email: employees.email,
        joinedOn: employees.joinedOn,
        designation: designations.name,
        department: departments.name,
        managerId: employees.managerId,
        presentAddress: employees.presentAddress,
        emergencyName: employees.emergencyName,
        emergencyRelation: employees.emergencyRelation,
        emergencyPhone: employees.emergencyPhone,
      })
      .from(employees)
      .leftJoin(designations, eq(designations.id, employees.designationId))
      .leftJoin(departments, eq(departments.id, employees.departmentId))
      .where(eq(employees.id, id));
    if (!me) throw notFound("Employee");
    const [manager] = me.managerId ? await db.select({ nameEn: employees.nameEn }).from(employees).where(eq(employees.id, me.managerId)) : [];
    const team = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.managerId, id), eq(employees.status, "active")));
    const [company] = await db.select({ portalPunch: companySettings.portalPunch }).from(companySettings).limit(1);
    return { ...me, managerName: manager?.nameEn ?? null, teamSize: team.length, portalPunch: company?.portalPunch ?? "approval" };
  });

  app.patch("/api/me", employee, async (req) => {
    const id = myEmployeeId(req);
    const body = profileBody.parse(req.body);
    const set = Object.fromEntries(Object.entries(body).map(([k, v]) => [k, empty(v)]));
    await db.update(employees).set({ ...set, updatedAt: new Date() }).where(eq(employees.id, id));
    await audit(ctx, currentUser(req), "portal.profile", "employee", id, body);
    void ctx.integrations?.emitEmployee("employee.updated", id);
    return { ok: true };
  });

  app.get("/api/me/attendance", employee, async (req) => {
    const id = myEmployeeId(req);
    const q = z.object({ month: month.optional() }).parse(req.query);
    const today = await companyToday(ctx);
    const m = q.month ?? today.slice(0, 7);
    const { from, to } = monthRange(m);
    const result = await computeAttendance(db, { from, to, employeeIds: [id] });
    const days = result.days.get(id) ?? [];
    // Punches added for me that still wait for approval: they do not count yet.
    const pending = await db
      .select({ id: attendanceCorrections.id, at: attendanceCorrections.at, source: attendanceCorrections.source })
      .from(attendanceCorrections)
      .where(
        and(
          eq(attendanceCorrections.employeeId, id),
          eq(attendanceCorrections.status, "pending"),
          gte(attendanceCorrections.at, zonedTime(from, -12 * 60, result.timeZone)),
          lte(attendanceCorrections.at, zonedTime(to, 36 * 60, result.timeZone)),
        ),
      )
      .orderBy(asc(attendanceCorrections.at));
    return { month: m, today, days, totals: days.reduce(addToTotals, emptyTotals()), pending };
  });

  /**
   * Punch from the portal, for when no device can be used (a power cut, a broken
   * device). It is saved as a punch added for the employee, marked as from the
   * portal, and counts once approved, or at once if the company allows that.
   */
  app.post("/api/me/punch", employee, async (req) => {
    const id = myEmployeeId(req);
    const me = currentUser(req);
    const body = punchBody.parse(req.body ?? {});
    const [company] = await db.select({ portalPunch: companySettings.portalPunch }).from(companySettings).limit(1);
    const mode = company?.portalPunch ?? "approval";
    if (mode === "off") throw new HttpError(403, "Punching from the portal is turned off. Ask HR.", "portal_punch_off");
    const now = new Date();
    const [last] = await db
      .select({ at: attendanceCorrections.at })
      .from(attendanceCorrections)
      .where(and(eq(attendanceCorrections.employeeId, id), eq(attendanceCorrections.source, "portal"), ne(attendanceCorrections.status, "rejected")))
      .orderBy(desc(attendanceCorrections.at))
      .limit(1);
    if (last && now.getTime() - last.at.getTime() < DOUBLE_TAP_MS) {
      throw new HttpError(409, "You punched less than two minutes ago. That punch is saved.", "double_punch");
    }
    const [person] = await db.select({ nameEn: employees.nameEn, nameBn: employees.nameBn }).from(employees).where(eq(employees.id, id));
    const auto = mode === "auto";
    const located = body.latitude !== undefined && body.longitude !== undefined;
    const [row] = await db
      .insert(attendanceCorrections)
      .values({
        employeeId: id,
        at: now,
        reason: "Punched from the portal",
        source: "portal",
        status: auto ? "approved" : "pending",
        requestedBy: me.id,
        requestedByName: person?.nameEn ?? me.name,
        ...(auto ? { decidedByName: "Approved automatically", decidedAt: now } : {}),
        latitude: located ? body.latitude : null,
        longitude: located ? body.longitude : null,
        accuracyMeters: located && body.accuracy !== undefined ? Math.round(body.accuracy) : null,
        ip: req.ip,
      })
      .returning();
    await audit(ctx, me, "correction.portal_punch", "correction", row!.id, { at: now.toISOString(), status: row!.status, located });
    void emitCorrection(ctx, "correction.created", row!.id);
    ctx.push?.portalPunch({ id: row!.id, nameEn: person?.nameEn ?? me.name, nameBn: person?.nameBn ?? null, at: now, pending: row!.status === "pending" });
    ctx.live.publish({ type: "portal_punch", punch: { id: row!.id, employeeId: id, employeeName: person?.nameEn ?? me.name, at: now.toISOString(), status: row!.status } });
    return { id: row!.id, at: now.toISOString(), status: row!.status };
  });

  app.get("/api/me/leave", employee, async (req) => {
    const id = myEmployeeId(req);
    const today = await companyToday(ctx);
    const year = Number(z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }).parse(req.query).year ?? today.slice(0, 4));
    const types = await db.select().from(leaveTypes).where(eq(leaveTypes.active, true)).orderBy(asc(leaveTypes.sortOrder), asc(leaveTypes.id));
    const asOf = year === Number(today.slice(0, 4)) ? today : `${year}-12-31`;
    const balances = (await leaveBalances(db, await personDates(db, [id]), year, asOf, { types })).get(id) ?? [];
    const requests = await selectRequests(ctx).where(eq(leaveRequests.employeeId, id)).orderBy(desc(leaveRequests.fromDate)).limit(100);
    const offered = types.filter((t) => balances.some((b) => b.leaveTypeId === t.id));
    return { year, asOf, types: offered, balances, requests };
  });

  app.post("/api/me/leave/preview", employee, async (req) => {
    const id = myEmployeeId(req);
    const body = requestBody.parse(req.body);
    const [type] = await db.select().from(leaveTypes).where(eq(leaveTypes.id, body.leaveTypeId));
    if (!type) throw notFound("Leave type");
    return checkLeaveRequest(db, { employeeId: id, type, from: body.from, to: body.to ?? body.from, half: body.halfDay ?? null, today: await companyToday(ctx) });
  });

  /** Ask for leave. With a line manager who has a portal account, they approve first; then HR. */
  app.post("/api/me/leave", employee, async (req) => {
    const id = myEmployeeId(req);
    const body = requestBody.parse(req.body);
    const today = await companyToday(ctx);
    const [emp] = await db.select({ managerId: employees.managerId }).from(employees).where(eq(employees.id, id));
    const [managerAccount] = emp?.managerId
      ? await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.employeeId, emp.managerId), eq(users.active, true)))
      : [];
    if (body.from < today && body.from < `${today.slice(0, 7)}-01`) throw new HttpError(400, "Leave in an earlier month must be recorded by HR.");
    const row = await createLeaveRequest(ctx, currentUser(req), { ...body, employeeId: id }, { approved: false, needsManager: !!managerAccount });
    void notify(ctx, { type: "leave_requested", requestId: row.id });
    return (await selectRequests(ctx).where(eq(leaveRequests.id, row.id)))[0];
  });

  /** Withdraw my own request while it waits. */
  app.post("/api/me/leave/:id/cancel", employee, async (req) => {
    const id = myEmployeeId(req);
    const { id: requestId } = idParams.parse(req.params);
    const [row] = await db.select().from(leaveRequests).where(and(eq(leaveRequests.id, requestId), eq(leaveRequests.employeeId, id)));
    if (!row) throw notFound("Leave request");
    if (row.status !== "pending") throw new HttpError(409, "Only leave that is still waiting can be withdrawn here. Ask HR to cancel approved leave.");
    const me = currentUser(req);
    await db
      .update(leaveRequests)
      .set({ status: "cancelled", decidedBy: me.id, decidedByName: me.name, decidedAt: new Date(), decisionNote: "Withdrawn" })
      .where(eq(leaveRequests.id, requestId));
    await audit(ctx, me, "leave.withdraw", "leave_request", requestId);
    void ctx.integrations?.emitLeave("leave.cancelled", requestId);
    return { ok: true };
  });

  /** My payslips: only months made final, and not held back. */
  app.get("/api/me/payslips", employee, async (req) => {
    const id = myEmployeeId(req);
    return db
      .select({ id: payslips.id, month: payrollRuns.month, net: payslips.net, earnings: payslips.earnings, deductions: payslips.deductions, finalizedAt: payrollRuns.finalizedAt })
      .from(payslips)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.runId))
      .where(and(eq(payslips.employeeId, id), eq(payrollRuns.status, "final"), eq(payslips.held, false)))
      .orderBy(desc(payrollRuns.month));
  });

  app.get("/api/me/payslips/:id", employee, async (req) => {
    const id = myEmployeeId(req);
    const { id: slipId } = idParams.parse(req.params);
    const [row] = await db
      .select({ slip: payslips, month: payrollRuns.month })
      .from(payslips)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.runId))
      .where(and(eq(payslips.id, slipId), eq(payslips.employeeId, id), eq(payrollRuns.status, "final"), eq(payslips.held, false)));
    if (!row) throw notFound("Payslip");
    const settings = await getPayrollSettings(db);
    return { ...row.slip, month: row.month, status: "final", currency: settings.currency };
  });

  /* ---------------- Line managers: their team ---------------- */

  async function teamIds(managerEmployeeId: number) {
    const rows = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.managerId, managerEmployeeId), eq(employees.status, "active")));
    return rows.map((r) => r.id);
  }

  app.get("/api/me/team", employee, async (req) => {
    const id = myEmployeeId(req);
    const ids = await teamIds(id);
    if (!ids.length) return { today: await companyToday(ctx), rows: [], waiting: [] };
    const today = await companyToday(ctx);
    const result = await computeAttendance(db, { from: today, to: today, employeeIds: ids });
    const rows = result.employees.map((e) => ({ employee: { id: e.id, code: e.code, nameEn: e.nameEn, designation: e.designation }, day: result.days.get(e.id)?.[0] ?? null }));
    const waiting = await selectRequests(ctx)
      .where(and(inArray(leaveRequests.employeeId, ids), eq(leaveRequests.status, "pending"), eq(leaveRequests.needsManager, true), isNull(leaveRequests.managerAt)))
      .orderBy(asc(leaveRequests.fromDate));
    const upcoming = await selectRequests(ctx)
      .where(and(inArray(leaveRequests.employeeId, ids), ne(leaveRequests.status, "rejected"), ne(leaveRequests.status, "cancelled"), isNotNull(leaveRequests.id)))
      .orderBy(desc(leaveRequests.fromDate))
      .limit(30);
    return { today, rows, waiting, recent: upcoming };
  });

  /** A line manager's decision. Approving passes it to HR; rejecting ends it. */
  app.post("/api/me/team/leave/:id/decision", employee, async (req) => {
    const id = myEmployeeId(req);
    const { id: requestId } = idParams.parse(req.params);
    const body = z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() }).strict().parse(req.body);
    const ids = await teamIds(id);
    const [row] = await db.select().from(leaveRequests).where(eq(leaveRequests.id, requestId));
    if (!row || !ids.includes(row.employeeId)) throw notFound("Leave request");
    if (row.status !== "pending" || row.managerAt) throw new HttpError(409, "This request has already been decided.", "decided");
    const me = currentUser(req);
    const now = new Date();
    if (body.approve) {
      await db.update(leaveRequests).set({ managerBy: me.id, managerByName: me.name, managerAt: now, decisionNote: body.note || null }).where(eq(leaveRequests.id, requestId));
    } else {
      await db
        .update(leaveRequests)
        .set({ status: "rejected", managerBy: me.id, managerByName: me.name, managerAt: now, decidedBy: me.id, decidedByName: me.name, decidedAt: now, decisionNote: body.note || null })
        .where(eq(leaveRequests.id, requestId));
    }
    await audit(ctx, me, body.approve ? "leave.manager_approve" : "leave.manager_reject", "leave_request", requestId, body.note ? { note: body.note } : undefined);
    void notify(ctx, { type: body.approve ? "leave_manager_approved" : "leave_decided", requestId });
    if (!body.approve) void ctx.integrations?.emitLeave("leave.rejected", requestId);
    return (await selectRequests(ctx).where(eq(leaveRequests.id, requestId)))[0];
  });

  /** Staff: who has a portal account (for the employee list). */
  app.get("/api/portal/accounts", staff, async () => {
    const people = await employeesInPeriod(db, { from: await companyToday(ctx), to: await companyToday(ctx) });
    const accounts = await db.select({ employeeId: users.employeeId, active: users.active, lastLoginAt: users.lastLoginAt }).from(users).where(eq(users.role, "employee"));
    return people.map((p) => ({ employeeId: p.id, account: accounts.find((a) => a.employeeId === p.id) ?? null }));
  });
}
