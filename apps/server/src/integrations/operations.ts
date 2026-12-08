/**
 * Everything other software can do, in one list. Each operation is served as a REST
 * endpoint under /api/v1 and as an MCP tool, described in the OpenAPI document, and
 * guarded by the same scope. Add an operation here and it appears in all three.
 */

import { and, asc, eq, gt, gte, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { addToTotals, emptyTotals } from "../attendance/engine.js";
import { companyTimeZone, computeAttendance, employeesInPeriod } from "../attendance/service.js";
import { CLOCK, DAY_KEY, dayKeyOf, daysBetween, monthRange, parseClock, zonedTime } from "../attendance/time.js";
import type { AuthUser } from "../auth/sessions.js";
import {
  attendanceCorrections,
  branches,
  companySettings,
  departments,
  designations,
  devices,
  employees,
  integrationEvents,
  leaveTypes,
  payrollRuns,
  webhooks,
  type ApiScope,
} from "../db/schema.js";
import { checkLeaveRequest, leaveBalances, personDates } from "../leave/service.js";
import { correctionOut, dayCounts, emitCorrection } from "../http/routes/attendance.js";
import { checkManager, employeeFields } from "../http/routes/employees.js";
import { companyToday, createLeaveRequest, decideLeaveRequest } from "../http/routes/leave.js";
import { audit, HttpError, notFound, type AppContext } from "../http/context.js";
import { notify } from "../notify/service.js";
import { APP_VERSION } from "../version.js";
import {
  dayOut,
  deviceOut,
  employeeBasic,
  employeeFull,
  employeeSearch,
  leaveRequestOut,
  listLeaveRequests,
  listPayrollRuns,
  listPayslips,
  listPunches,
  loadEmployee,
  selectEmployeeRows,
  totalsOut,
} from "./data.js";
import { EVENT_CATALOG, EVENT_TYPES, isEventType, TEST_EVENT, visibleEventTypes } from "./events.js";
import { newWebhookSecret, webhookUrlProblem } from "./service.js";

/** Who is calling: an API key (or the ADMIN_API_TOKEN, which has every scope). */
export interface ApiAuth {
  user: AuthUser;
  scopes: ReadonlySet<ApiScope>;
  /** Null for the ADMIN_API_TOKEN. */
  keyId: number | null;
}

export interface Operation {
  /** MCP tool name and OpenAPI operationId. */
  name: string;
  title: string;
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** OpenAPI style: /api/v1/employees/{id}. */
  path: string;
  /** Null: any valid key. */
  scope: ApiScope | null;
  tag: string;
  description: string;
  input: z.ZodObject;
  /** Inputs taken from the path; the rest come from the query (GET, DELETE) or the JSON body. */
  pathParams?: string[];
  readOnly: boolean;
  destructive?: boolean;
  idempotent?: boolean;
  /** Not offered as an MCP tool (plumbing for other programs, not for people). */
  restOnly?: boolean;
  /** HTTP status on success (default 200). */
  created?: boolean;
  run(ctx: AppContext, auth: ApiAuth, input: any): Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/* ------------------------------------------------------------------ */
/* Inputs                                                               */
/* ------------------------------------------------------------------ */

const id = (what: string) => z.coerce.number().int().positive().describe(what);
const day = z.string().regex(DAY_KEY, "Use a date like 2026-12-01.");
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-12.");
const limit = z.coerce.number().int().min(1).max(500).default(100).describe("Most results to return (1-500, default 100).");
const cursor = z
  .string()
  .regex(/^\d+$/, "Use the next_cursor value from the previous page.")
  .optional()
  .describe("next_cursor from the previous page. Leave out for the first page.");
const dateTime = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), "Use an ISO 8601 date and time, like 2026-12-01T09:00:00+06:00.");

/** A page of results, oldest first, and the cursor for the next one (null when there is no more). */
function page<T extends { id: number }>(rows: T[], max: number) {
  return { data: rows, next_cursor: rows.length === max && rows.length ? String(rows[rows.length - 1]!.id) : null };
}

const need = (auth: ApiAuth, scope: ApiScope) => {
  if (!auth.scopes.has(scope)) throw new HttpError(403, `This API key does not have the ${scope} permission.`, "missing_scope");
};

/* Employees: the same fields and checks as the employee form, in snake_case. */
const snake = (k: string) => (k === "nameEn" ? "name" : k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()));
const FIELD_NAMES = Object.fromEntries(Object.keys(employeeFields).map((k) => [snake(k), k])) as Record<string, keyof typeof employeeFields>;
const PAYMENT_FIELDS = new Set(["paymentMethod", "bankName", "bankBranch", "bankAccountName", "bankAccountNo", "bankRoutingNo", "walletProvider", "walletNumber"]);
const byName = z.string().trim().min(1).max(100);
const employeeShape = {
  ...Object.fromEntries(Object.entries(FIELD_NAMES).map(([s, c]) => [s, employeeFields[c]])),
  branch: byName.optional().describe("Branch by name, instead of branch_id. It must already exist."),
  department: byName.optional().describe("Department by name, instead of department_id. It must already exist."),
  designation: byName.optional().describe("Designation by name, instead of designation_id. It must already exist."),
} as Record<string, z.ZodType>;
employeeShape.code = (employeeShape.code as z.ZodString).describe("The company's own employee number, unique, e.g. EMP-0101.");
employeeShape.name = (employeeShape.name as z.ZodString).describe("Full name in English (devices show English only).");
employeeShape.device_user_id = (employeeShape.device_user_id as z.ZodType).describe("The number this person uses on every Tipsoi device (1-99999999).");
const employeeCreate = z.object(employeeShape).strict();
const employeePatch = employeeCreate.partial().strict();

/** Turn API fields into database values: names to ids, and only what was sent. */
async function employeeValues(ctx: AppContext, auth: ApiAuth, input: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined || k === "branch" || k === "department" || k === "designation") continue;
    const field = FIELD_NAMES[k];
    if (!field) continue;
    if (PAYMENT_FIELDS.has(field)) need(auth, "payroll:read");
    out[field] = v;
  }
  const lookups = [
    ["branch", branches, "branchId"],
    ["department", departments, "departmentId"],
    ["designation", designations, "designationId"],
  ] as const;
  for (const [key, table, field] of lookups) {
    const name = input[key] as string | undefined;
    if (!name) continue;
    const [row] = await ctx.db.select({ id: table.id }).from(table).where(sql`lower(${table.name}) = lower(${name})`);
    if (!row) throw new HttpError(400, `There is no ${key} named "${name}". Add it in Settings first, or use ${key}_id.`, "unknown_" + key);
    out[field] = row.id;
  }
  if (out.status === "active") out.leftOn = null;
  return out as Partial<typeof employees.$inferInsert>;
}

async function createEmployee(ctx: AppContext, auth: ApiAuth, input: Record<string, unknown>) {
  const values = await employeeValues(ctx, auth, input);
  await checkManager(ctx.db, null, values.managerId);
  const [row] = await ctx.db.insert(employees).values(values as typeof employees.$inferInsert).returning({ id: employees.id });
  await audit(ctx, auth.user, "employee.create", "employee", row!.id, { code: values.code, nameEn: values.nameEn });
  void ctx.integrations?.emitEmployee("employee.created", row!.id);
  return employeeFull((await loadEmployee(ctx.db, row!.id))!, auth.scopes.has("payroll:read"));
}

async function updateEmployee(ctx: AppContext, auth: ApiAuth, employeeId: number, input: Record<string, unknown>) {
  const values = await employeeValues(ctx, auth, input);
  await checkManager(ctx.db, employeeId, values.managerId);
  const [row] = await ctx.db
    .update(employees)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(employees.id, employeeId))
    .returning({ id: employees.id });
  if (!row) throw notFound("Employee");
  await audit(ctx, auth.user, "employee.update", "employee", employeeId, values);
  void ctx.integrations?.emitEmployee("employee.updated", employeeId);
  return employeeFull((await loadEmployee(ctx.db, employeeId))!, auth.scopes.has("payroll:read"));
}

async function today(ctx: AppContext) {
  return companyToday(ctx);
}

/* ------------------------------------------------------------------ */
/* The operations                                                       */
/* ------------------------------------------------------------------ */

export const OPERATIONS: Operation[] = [
  {
    name: "get_api_info",
    title: "About this OpenTipsoi",
    method: "GET",
    path: "/api/v1",
    scope: null,
    tag: "General",
    description: "The company, its time zone, how it writes times of day (12h or 24h), today's date there, and what this API key may do.",
    input: z.object({}),
    readOnly: true,
    async run(ctx, auth) {
      const [company] = await ctx.db.select().from(companySettings).limit(1);
      const timeZone = company?.timeZone ?? "Asia/Dhaka";
      return {
        api_version: "v1",
        app_version: APP_VERSION,
        company: { name: company?.name ?? null, time_zone: timeZone, time_format: company?.timeFormat ?? "12h" },
        today: dayKeyOf(new Date(), timeZone),
        key: { id: auth.keyId, name: auth.user.name, scopes: [...auth.scopes] },
      };
    },
  },

  /* ---------------- Employees ---------------- */
  {
    name: "list_employees",
    title: "List or search employees",
    method: "GET",
    path: "/api/v1/employees",
    scope: "employees:read",
    tag: "Employees",
    description:
      "Employees, oldest record first. Search matches name (English or Bangla), employee number, device ID, phone or email. Use updated_since to sync only what changed.",
    input: z.object({
      search: z.string().trim().max(100).optional().describe("Part of a name, employee number, device ID, phone or email."),
      status: z.enum(["active", "left", "all"]).default("active").describe("active (default), left or all."),
      branch_id: id("Only this branch.").optional(),
      department_id: id("Only this department.").optional(),
      updated_since: dateTime.optional().describe("Only employees changed at or after this time (ISO 8601)."),
      limit,
      cursor,
    }),
    readOnly: true,
    async run(ctx, _auth, q) {
      const where: SQL[] = [];
      if (q.status !== "all") where.push(eq(employees.status, q.status));
      if (q.branch_id) where.push(eq(employees.branchId, q.branch_id));
      if (q.department_id) where.push(eq(employees.departmentId, q.department_id));
      if (q.search) where.push(employeeSearch(q.search));
      if (q.updated_since) where.push(gte(employees.updatedAt, new Date(q.updated_since)));
      if (q.cursor) where.push(gt(employees.id, Number(q.cursor)));
      const rows = await selectEmployeeRows(ctx.db).where(and(...where)).orderBy(asc(employees.id)).limit(q.limit);
      return page(rows.map(employeeBasic), q.limit);
    },
  },
  {
    name: "get_employee",
    title: "Get one employee",
    method: "GET",
    path: "/api/v1/employees/{id}",
    pathParams: ["id"],
    scope: "employees:read",
    tag: "Employees",
    description: "Everything about one employee. Bank and wallet details are included only for keys with payroll:read.",
    input: z.object({ id: id("OpenTipsoi's employee id.") }),
    readOnly: true,
    async run(ctx, auth, q) {
      const row = await loadEmployee(ctx.db, q.id);
      if (!row) throw notFound("Employee");
      return employeeFull(row, auth.scopes.has("payroll:read"));
    },
  },
  {
    name: "get_employee_by_code",
    title: "Get an employee by employee number",
    method: "GET",
    path: "/api/v1/employees/by-code/{code}",
    pathParams: ["code"],
    scope: "employees:read",
    tag: "Employees",
    description: "Find an employee by the company's own employee number, the usual key when syncing with an ERP.",
    input: z.object({ code: z.string().trim().min(1).max(40).describe("Employee number, e.g. EMP-0101.") }),
    readOnly: true,
    async run(ctx, auth, q) {
      const [row] = await selectEmployeeRows(ctx.db).where(eq(employees.code, q.code)).limit(1);
      if (!row) throw notFound("Employee");
      return employeeFull(row, auth.scopes.has("payroll:read"));
    },
  },
  {
    name: "create_employee",
    title: "Add an employee",
    method: "POST",
    path: "/api/v1/employees",
    scope: "employees:write",
    tag: "Employees",
    description:
      "Add an employee. code and name are required. Branch, department and designation can be given by id or by name. Payment details need payroll:read as well. This does not put the person on devices; do that from their page in OpenTipsoi.",
    input: employeeCreate,
    readOnly: false,
    created: true,
    run: (ctx, auth, input) => createEmployee(ctx, auth, input),
  },
  {
    name: "update_employee",
    title: "Change an employee",
    method: "PATCH",
    path: "/api/v1/employees/{id}",
    pathParams: ["id"],
    scope: "employees:write",
    tag: "Employees",
    description: 'Change some of an employee\'s details; fields left out stay as they are. To record that someone left, send status "left" and left_on.',
    input: employeePatch.extend({ id: id("OpenTipsoi's employee id.") }),
    readOnly: false,
    idempotent: true,
    run: (ctx, auth, { id: employeeId, ...input }) => updateEmployee(ctx, auth, employeeId, input),
  },
  {
    name: "upsert_employee_by_code",
    title: "Add or change an employee by employee number",
    method: "PUT",
    path: "/api/v1/employees/by-code/{code}",
    pathParams: ["code"],
    scope: "employees:write",
    tag: "Employees",
    description: "For ERPs that own employee records: changes the employee with this number, or adds them (name is then required). Safe to repeat.",
    input: employeePatch.omit({ code: true }).extend({ code: z.string().trim().min(1).max(40).describe("Employee number, e.g. EMP-0101.") }),
    readOnly: false,
    idempotent: true,
    restOnly: true,
    async run(ctx, auth, input) {
      const [existing] = await ctx.db.select({ id: employees.id }).from(employees).where(eq(employees.code, input.code));
      if (existing) return updateEmployee(ctx, auth, existing.id, input);
      if (!input.name) throw new HttpError(400, "This employee number is new: send name to add the person.", "invalid");
      return createEmployee(ctx, auth, input);
    },
  },
  {
    name: "list_org_units",
    title: "List branches, departments and designations",
    method: "GET",
    path: "/api/v1/org",
    scope: "employees:read",
    tag: "Employees",
    description: "The company's branches (offices or sites), departments and designations (job titles), with their ids.",
    input: z.object({}),
    readOnly: true,
    async run(ctx) {
      const list = (t: typeof branches | typeof departments | typeof designations) => ctx.db.select({ id: t.id, name: t.name }).from(t).orderBy(asc(t.name));
      return { branches: await list(branches), departments: await list(departments), designations: await list(designations) };
    },
  },

  /* ---------------- Attendance ---------------- */
  {
    name: "get_today_overview",
    title: "Today at a glance",
    method: "GET",
    path: "/api/v1/attendance/today",
    scope: "attendance:read",
    tag: "Attendance",
    description: "Counts for today (present, late, absent, not in yet, on leave) and who is in each group. Start here for questions about today.",
    input: z.object({ branch_id: id("Only this branch.").optional(), department_id: id("Only this department.").optional() }),
    readOnly: true,
    async run(ctx, _auth, q) {
      const date = await today(ctx);
      const result = await computeAttendance(ctx.db, { from: date, to: date, branchId: q.branch_id, departmentId: q.department_id });
      const rows = result.employees.map((e) => ({ e, d: result.days.get(e.id)![0]! })).filter((r) => r.d.kind !== "not_employed");
      const who = (pick: (r: (typeof rows)[number]) => boolean) =>
        rows.filter(pick).map((r) => ({ id: r.e.id, code: r.e.code, name: r.e.nameEn, in: r.d.in, late_minutes: r.d.lateMinutes, leave: r.d.leave?.name ?? null }));
      return {
        date,
        time_zone: result.timeZone,
        counts: dayCounts(rows.map((r) => r.d)),
        late: who((r) => r.d.late),
        absent: who((r) => r.d.status === "absent"),
        not_in_yet: who((r) => r.d.status === "not_in_yet"),
        on_leave: who((r) => r.d.status === "leave"),
        still_in: who((r) => r.d.stillIn),
      };
    },
  },
  {
    name: "get_daily_attendance",
    title: "Daily attendance",
    method: "GET",
    path: "/api/v1/attendance/daily",
    scope: "attendance:read",
    tag: "Attendance",
    description:
      "Attendance worked out per person per day: status, first in, last out, worked minutes, late, early leave, overtime, leave and holidays. Give date for one day, or from and to (up to 31 days). Times are ISO 8601; dates are the company's local dates.",
    input: z.object({
      date: day.optional().describe("One day (company date). Default: today."),
      from: day.optional().describe("First day of a period, with to."),
      to: day.optional().describe("Last day of a period (at most 31 days)."),
      employee_id: id("Only this employee.").optional(),
      branch_id: id("Only this branch.").optional(),
      department_id: id("Only this department.").optional(),
    }),
    readOnly: true,
    async run(ctx, _auth, q) {
      const from = q.from ?? q.date ?? (await today(ctx));
      const to = q.to ?? (q.from ? q.from : from);
      if (to < from) throw new HttpError(400, "to must be on or after from.", "invalid");
      if (daysBetween(from, to).length > 31) throw new HttpError(400, "Ask for at most 31 days at a time.", "invalid");
      const result = await computeAttendance(ctx.db, {
        from,
        to,
        employeeIds: q.employee_id ? [q.employee_id] : undefined,
        branchId: q.branch_id,
        departmentId: q.department_id,
      });
      const data = result.employees.flatMap((e) => (result.days.get(e.id) ?? []).filter((d) => d.kind !== "not_employed").map((d) => dayOut(e, d)));
      return { from, to, time_zone: result.timeZone, data };
    },
  },
  {
    name: "get_monthly_attendance",
    title: "Monthly attendance summary",
    method: "GET",
    path: "/api/v1/attendance/monthly",
    scope: "attendance:read",
    tag: "Attendance",
    description: "One line per person for a month: days present, late, absent, on leave, worked and overtime minutes. Days still to come count as scheduled only.",
    input: z.object({
      month: month.describe("Month, like 2026-12."),
      employee_id: id("Only this employee.").optional(),
      branch_id: id("Only this branch.").optional(),
      department_id: id("Only this department.").optional(),
    }),
    readOnly: true,
    async run(ctx, _auth, q) {
      const { from, to } = monthRange(q.month);
      const result = await computeAttendance(ctx.db, { from, to, employeeIds: q.employee_id ? [q.employee_id] : undefined, branchId: q.branch_id, departmentId: q.department_id });
      return {
        month: q.month,
        from,
        to,
        data: result.employees.map((e) => ({
          employee: { id: e.id, code: e.code, name: e.nameEn, branch: e.branch, department: e.department },
          ...totalsOut((result.days.get(e.id) ?? []).reduce(addToTotals, emptyTotals())),
        })),
      };
    },
  },
  {
    name: "list_punches",
    title: "List punches",
    method: "GET",
    path: "/api/v1/punches",
    scope: "attendance:read",
    tag: "Attendance",
    description:
      "Every punch exactly as devices sent it, oldest first. To copy punches into another system, keep the last next_cursor and ask again with it: you get only new punches, none twice.",
    input: z.object({
      from: dateTime.optional().describe("Punched at or after this time."),
      to: dateTime.optional().describe("Punched at or before this time."),
      employee_id: id("Only this employee.").optional(),
      device_serial: z.string().max(64).optional().describe("Only this device."),
      limit,
      cursor,
    }),
    readOnly: true,
    async run(ctx, _auth, q) {
      const rows = await listPunches(ctx.db, {
        from: q.from ? new Date(q.from) : undefined,
        to: q.to ? new Date(q.to) : undefined,
        employeeId: q.employee_id,
        deviceSerial: q.device_serial,
        after: q.cursor ? Number(q.cursor) : undefined,
        limit: q.limit,
      });
      return page(rows, q.limit);
    },
  },
  {
    name: "add_missed_punch",
    title: "Add a missed punch",
    method: "POST",
    path: "/api/v1/attendance/corrections",
    scope: "attendance:write",
    tag: "Attendance",
    description:
      "Record a punch someone forgot or could not make (a field visit, a broken device). It waits for an owner or admin to approve it in OpenTipsoi before it counts.",
    input: z.object({
      employee_id: id("OpenTipsoi's employee id."),
      date: day.describe("Company date of the punch."),
      time: z.string().regex(CLOCK, "Use a 24-hour time like 09:05.").describe("Company time, 24-hour, like 09:05."),
      reason: z.string().trim().min(3, "Say why this punch is being added.").max(500).describe("Why it is being added."),
    }),
    readOnly: false,
    created: true,
    async run(ctx, auth, body) {
      const [person] = await ctx.db.select({ id: employees.id, nameEn: employees.nameEn }).from(employees).where(eq(employees.id, body.employee_id));
      if (!person) throw notFound("Employee");
      const at = zonedTime(body.date, parseClock(body.time), await companyTimeZone(ctx.db));
      if (at.getTime() > Date.now() + 5 * 60_000) throw new HttpError(400, "A punch cannot be added for a time that has not come yet.");
      const [row] = await ctx.db
        .insert(attendanceCorrections)
        .values({ employeeId: body.employee_id, at, reason: body.reason, status: "pending", requestedBy: null, requestedByName: auth.user.name })
        .returning({ id: attendanceCorrections.id });
      await audit(ctx, auth.user, "correction.create", "correction", row!.id, { employee: person.nameEn, at: at.toISOString(), reason: body.reason, status: "pending" });
      void emitCorrection(ctx, "correction.created", row!.id);
      return correctionOut(ctx, row!.id);
    },
  },

  /* ---------------- Leave ---------------- */
  {
    name: "list_leave_types",
    title: "List leave types",
    method: "GET",
    path: "/api/v1/leave/types",
    scope: "leave:read",
    tag: "Leave",
    description: "Kinds of leave (casual, sick, earned…) with their ids, codes and yearly allowance.",
    input: z.object({}),
    readOnly: true,
    async run(ctx) {
      const rows = await ctx.db.select().from(leaveTypes).where(eq(leaveTypes.active, true)).orderBy(asc(leaveTypes.sortOrder), asc(leaveTypes.id));
      return rows.map((t) => ({ id: t.id, name: t.name, code: t.code, paid: t.paid, accrual: t.accrual, days_per_year: t.daysPerYear }));
    },
  },
  {
    name: "list_leave_requests",
    title: "List leave requests",
    method: "GET",
    path: "/api/v1/leave/requests",
    scope: "leave:read",
    tag: "Leave",
    description: "Leave requests, oldest first. from and to find leave that overlaps that period.",
    input: z.object({
      status: z.enum(["pending", "approved", "rejected", "cancelled", "all"]).default("all"),
      employee_id: id("Only this employee.").optional(),
      from: day.optional().describe("Leave that ends on or after this date."),
      to: day.optional().describe("Leave that starts on or before this date."),
      limit,
      cursor,
    }),
    readOnly: true,
    async run(ctx, _auth, q) {
      const rows = await listLeaveRequests(ctx.db, { status: q.status, employeeId: q.employee_id, from: q.from, to: q.to, after: q.cursor ? Number(q.cursor) : undefined, limit: q.limit });
      return page(rows, q.limit);
    },
  },
  {
    name: "get_leave_balances",
    title: "Leave balances",
    method: "GET",
    path: "/api/v1/leave/balances",
    scope: "leave:read",
    tag: "Leave",
    description: "How much leave each person has: built up, carried over, used, waiting for a decision and still available, per leave type.",
    input: z.object({
      employee_id: id("Only this employee.").optional(),
      year: z.coerce.number().int().min(2000).max(2100).optional().describe("Default: this year."),
      branch_id: id("Only this branch.").optional(),
    }),
    readOnly: true,
    async run(ctx, _auth, q) {
      const now = await today(ctx);
      const year = q.year ?? Number(now.slice(0, 4));
      const asOf = year === Number(now.slice(0, 4)) ? now : `${year}-12-31`;
      const people = await employeesInPeriod(ctx.db, { from: `${year}-01-01`, to: `${year}-12-31`, employeeIds: q.employee_id ? [q.employee_id] : undefined, branchId: q.branch_id });
      const types = await ctx.db.select().from(leaveTypes).where(eq(leaveTypes.active, true)).orderBy(asc(leaveTypes.sortOrder), asc(leaveTypes.id));
      const balances = await leaveBalances(ctx.db, await personDates(ctx.db, people.map((p) => p.id)), year, asOf, { types });
      const typeById = new Map(types.map((t) => [t.id, t]));
      return {
        year,
        as_of: asOf,
        data: people.map((p) => ({
          employee: { id: p.id, code: p.code, name: p.nameEn },
          balances: (balances.get(p.id) ?? []).map((b) => ({
            leave_type: { id: b.leaveTypeId, name: typeById.get(b.leaveTypeId)?.name ?? null, code: typeById.get(b.leaveTypeId)?.code ?? null },
            accrued: b.accrued,
            carried_in: b.carriedIn,
            adjustments: b.adjustments,
            entitlement: b.entitlement,
            used: b.used,
            pending: b.pending,
            available: b.available,
            eligible_from: b.eligibleFrom,
          })),
        })),
      };
    },
  },
  {
    name: "request_leave",
    title: "Ask for leave",
    method: "POST",
    path: "/api/v1/leave/requests",
    scope: "leave:write",
    tag: "Leave",
    description:
      "Ask for leave for an employee. It is checked against their balance first. It waits for a decision unless approved is true (for leave already approved elsewhere, e.g. in your ERP).",
    input: z.object({
      employee_id: id("OpenTipsoi's employee id."),
      leave_type_id: id("From list_leave_types."),
      from: day.describe("First day."),
      to: day.optional().describe("Last day. Default: the same as from."),
      half_day: z.enum(["first", "second"]).nullable().optional().describe("For one day only: which half."),
      reason: z.string().trim().max(1000).optional(),
      approved: z.boolean().default(false).describe("Record it as approved straight away."),
    }),
    readOnly: false,
    created: true,
    async run(ctx, auth, b) {
      const row = await createLeaveRequest(
        ctx,
        auth.user,
        { employeeId: b.employee_id, leaveTypeId: b.leave_type_id, from: b.from, to: b.to, halfDay: b.half_day, reason: b.reason },
        { approved: b.approved, needsManager: false },
      );
      if (!b.approved) void notify(ctx, { type: "leave_requested", requestId: row.id });
      return leaveRequestOut(ctx.db, row.id);
    },
  },
  {
    name: "check_leave_request",
    title: "Check a leave request before asking",
    method: "POST",
    path: "/api/v1/leave/check",
    scope: "leave:read",
    tag: "Leave",
    description: "How many leave days a request would take and whether it is allowed, without saving anything.",
    input: z.object({
      employee_id: id("OpenTipsoi's employee id."),
      leave_type_id: id("From list_leave_types."),
      from: day,
      to: day.optional(),
      half_day: z.enum(["first", "second"]).nullable().optional(),
    }),
    readOnly: true,
    async run(ctx, _auth, b) {
      const [type] = await ctx.db.select().from(leaveTypes).where(eq(leaveTypes.id, b.leave_type_id));
      if (!type) throw notFound("Leave type");
      const check = await checkLeaveRequest(ctx.db, { employeeId: b.employee_id, type, from: b.from, to: b.to ?? b.from, half: b.half_day ?? null, today: await today(ctx) });
      return { allowed: check.problems.length === 0, days: check.days, problems: check.problems };
    },
  },
  {
    name: "decide_leave",
    title: "Approve, reject or cancel leave",
    method: "POST",
    path: "/api/v1/leave/requests/{id}/decision",
    pathParams: ["id"],
    scope: "leave:write",
    tag: "Leave",
    description: "Approve or reject a request that is waiting, or cancel one that is waiting or approved. Approving checks the balance again. The employee is told.",
    input: z.object({
      id: id("Leave request id."),
      decision: z.enum(["approve", "reject", "cancel"]),
      note: z.string().trim().max(500).optional().describe("Shown to the employee."),
    }),
    readOnly: false,
    destructive: true,
    async run(ctx, auth, b) {
      const status = b.decision === "approve" ? "approved" : b.decision === "reject" ? "rejected" : "cancelled";
      await decideLeaveRequest(ctx, auth.user, b.id, status, b.note);
      return leaveRequestOut(ctx.db, b.id);
    },
  },

  /* ---------------- Payroll ---------------- */
  {
    name: "list_payroll_months",
    title: "List payroll months",
    method: "GET",
    path: "/api/v1/payroll/runs",
    scope: "payroll:read",
    tag: "Payroll",
    description: "Every payroll month, draft or final, with totals (held payslips left out of the totals).",
    input: z.object({}),
    readOnly: true,
    run: (ctx) => listPayrollRuns(ctx.db),
  },
  {
    name: "get_payslips",
    title: "Payslips for a month",
    method: "GET",
    path: "/api/v1/payroll/runs/{month}/payslips",
    pathParams: ["month"],
    scope: "payroll:read",
    tag: "Payroll",
    description: "Every payslip of a month with each earning and deduction line, for accounting or bank transfers. Draft months can still change.",
    input: z.object({ month: month.describe("Month, like 2026-11."), employee_id: id("Only this employee.").optional() }),
    readOnly: true,
    async run(ctx, _auth, q) {
      const [run] = await ctx.db.select().from(payrollRuns).where(eq(payrollRuns.month, q.month));
      if (!run) throw notFound("Payroll month");
      return { month: run.month, status: run.status, data: await listPayslips(ctx.db, run.id, q.employee_id) };
    },
  },

  /* ---------------- Devices ---------------- */
  {
    name: "list_devices",
    title: "List devices",
    method: "GET",
    path: "/api/v1/devices",
    scope: "devices:read",
    tag: "Devices",
    description: "Tipsoi devices, whether each is approved and online, and when it was last seen.",
    input: z.object({}),
    readOnly: true,
    async run(ctx) {
      const online = new Set(ctx.gateway.onlineSerials());
      const rows = await ctx.db.select().from(devices).orderBy(asc(devices.id));
      return rows.map((d) => deviceOut(d, online.has(d.serial)));
    },
  },

  /* ---------------- Events ---------------- */
  {
    name: "list_events",
    title: "Recent events",
    method: "GET",
    path: "/api/v1/events",
    scope: null,
    tag: "Events",
    description:
      "What happened, oldest first: the same events webhooks receive, kept for 30 days. Poll with the last next_cursor to get only new ones. Only events this key may read are shown.",
    input: z.object({
      types: z
        .string()
        .max(500)
        .optional()
        .describe("Comma-separated event types, e.g. punch.created,leave.approved. Default: all this key may read."),
      limit,
      cursor,
    }),
    readOnly: true,
    async run(ctx, auth, q) {
      const visible = visibleEventTypes(auth.scopes);
      let types: string[] = visible;
      if (q.types) {
        const asked = q.types.split(",").map((t: string) => t.trim()).filter(Boolean);
        const unknown = asked.filter((t: string) => !isEventType(t));
        if (unknown.length) throw new HttpError(400, `Unknown event type: ${unknown.join(", ")}.`, "invalid");
        types = asked.filter((t: string) => (visible as string[]).includes(t));
      }
      if (!types.length) return { data: [], next_cursor: null };
      const where: SQL[] = [inArray(integrationEvents.type, types)];
      if (q.cursor) where.push(gt(integrationEvents.id, Number(q.cursor)));
      const rows = await ctx.db.select().from(integrationEvents).where(and(...where)).orderBy(asc(integrationEvents.id)).limit(q.limit);
      const out = page(rows.map((r) => ({ id: r.id, type: r.type, timestamp: r.occurredAt.toISOString(), data: r.data })), q.limit);
      return { ...out, data: out.data.map((e) => ({ ...e, id: `evt_${e.id}` })) };
    },
  },

  /* ---------------- Webhooks for programs (Zapier, n8n, Make) ---------------- */
  {
    name: "list_webhooks",
    title: "List this key's webhooks",
    method: "GET",
    path: "/api/v1/webhooks",
    scope: "webhooks:manage",
    tag: "Webhooks",
    description: "Webhooks this key added. (Webhooks added in Settings are managed there.)",
    input: z.object({}),
    readOnly: true,
    restOnly: true,
    async run(ctx, auth) {
      const rows = await ctx.db.select().from(webhooks).where(auth.keyId === null ? undefined : eq(webhooks.apiKeyId, auth.keyId)).orderBy(asc(webhooks.id));
      return rows.map(webhookOut);
    },
  },
  {
    name: "create_webhook",
    title: "Add a webhook",
    method: "POST",
    path: "/api/v1/webhooks",
    scope: "webhooks:manage",
    tag: "Webhooks",
    description:
      "Ask OpenTipsoi to POST events to a URL. The answer includes the signing secret, shown only this once. Events need the matching read permission on this key.",
    input: z.object({
      url: z.string().max(2000).describe("Where to send events."),
      events: z.array(z.string()).min(1).max(EVENT_TYPES.length + 1).describe('Event types, or ["*"] for every one this key may read.'),
      name: z.string().trim().min(1).max(100).optional(),
    }),
    readOnly: false,
    created: true,
    restOnly: true,
    async run(ctx, auth, b) {
      const problem = webhookUrlProblem(b.url, ctx.integrations?.allowLoopback);
      if (problem) throw new HttpError(400, problem, "invalid_url");
      const visible = new Set<string>(visibleEventTypes(auth.scopes));
      const events = b.events.includes("*") ? [...visible] : b.events;
      for (const e of events) {
        if (!isEventType(e)) throw new HttpError(400, `Unknown event type: ${e}.`, "invalid");
        if (!visible.has(e)) throw new HttpError(403, `This API key may not read ${e} (needs ${EVENT_CATALOG[e].scope}).`, "missing_scope");
      }
      if (!events.length) throw new HttpError(400, "This API key may not read any events.", "missing_scope");
      const secret = newWebhookSecret();
      const [row] = await ctx.db
        .insert(webhooks)
        .values({
          name: b.name ?? new URL(b.url).host,
          url: b.url,
          secretEnc: ctx.integrations!.encryptSecret(secret),
          events,
          apiKeyId: auth.keyId,
          createdByName: auth.user.name,
        })
        .returning();
      ctx.integrations?.invalidate();
      await audit(ctx, auth.user, "webhook.create", "webhook", row!.id, { url: b.url, events });
      return { ...webhookOut(row!), secret };
    },
  },
  {
    name: "delete_webhook",
    title: "Remove a webhook",
    method: "DELETE",
    path: "/api/v1/webhooks/{id}",
    pathParams: ["id"],
    scope: "webhooks:manage",
    tag: "Webhooks",
    description: "Stop sending events to a webhook this key added.",
    input: z.object({ id: id("Webhook id.") }),
    readOnly: false,
    destructive: true,
    idempotent: true,
    restOnly: true,
    async run(ctx, auth, q) {
      const where = auth.keyId === null ? eq(webhooks.id, q.id) : and(eq(webhooks.id, q.id), eq(webhooks.apiKeyId, auth.keyId));
      const [row] = await ctx.db.delete(webhooks).where(where).returning({ id: webhooks.id, url: webhooks.url });
      if (!row) throw notFound("Webhook");
      ctx.integrations?.invalidate();
      await audit(ctx, auth.user, "webhook.delete", "webhook", q.id, { url: row.url });
      return { ok: true };
    },
  },
];

export function webhookOut(w: typeof webhooks.$inferSelect) {
  return {
    id: w.id,
    name: w.name,
    url: w.url,
    events: w.events,
    active: w.active,
    disabled_reason: w.disabledReason,
    created_at: w.createdAt.toISOString(),
    last_success_at: w.lastSuccessAt?.toISOString() ?? null,
    last_failure_at: w.lastFailureAt?.toISOString() ?? null,
  };
}

