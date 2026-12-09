/**
 * What other software sees: employees, punches, attendance, leave, payroll and devices
 * in a stable snake_case shape. The REST API (/api/v1), the MCP tools and webhook
 * events all use these, so a field means the same thing everywhere.
 */

import { and, asc, desc, eq, gt, gte, ilike, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import type { DayResult, Totals } from "../attendance/engine.js";
import type { AttendanceEmployee } from "../attendance/service.js";
import type { Database } from "../db/index.js";
import {
  branches,
  departments,
  designations,
  devices,
  employees,
  leaveRequests,
  leaveTypes,
  payrollRuns,
  payslips,
  punches,
} from "../db/schema.js";

export type EmployeeRow = typeof employees.$inferSelect;

const employeeJoin = { e: employees, branch: branches.name, department: departments.name, designation: designations.name };

export function selectEmployeeRows(db: Database) {
  return db
    .select(employeeJoin)
    .from(employees)
    .leftJoin(branches, eq(branches.id, employees.branchId))
    .leftJoin(departments, eq(departments.id, employees.departmentId))
    .leftJoin(designations, eq(designations.id, employees.designationId));
}
export type EmployeeJoined = { e: EmployeeRow; branch: string | null; department: string | null; designation: string | null };

const ref = (id: number | null, name: string | null) => (id === null ? null : { id, name });

/** The fields every employee record carries, in lists, single records and webhook events. */
export function employeeBasic(r: EmployeeJoined) {
  const e = r.e;
  return {
    id: e.id,
    code: e.code,
    device_user_id: e.deviceUserId,
    name: e.nameEn,
    name_bn: e.nameBn,
    email: e.email,
    phone: e.phone,
    status: e.status,
    branch: ref(e.branchId, r.branch),
    department: ref(e.departmentId, r.department),
    designation: ref(e.designationId, r.designation),
    manager_id: e.managerId,
    joined_on: e.joinedOn,
    confirmed_on: e.confirmedOn,
    left_on: e.leftOn,
    created_at: e.createdAt.toISOString(),
    updated_at: e.updatedAt.toISOString(),
  };
}

/** Everything about one employee. Payment details only for keys that may see payroll. */
export function employeeFull(r: EmployeeJoined, withPayment: boolean) {
  const e = r.e;
  return {
    ...employeeBasic(r),
    gender: e.gender,
    date_of_birth: e.dateOfBirth,
    national_id: e.nationalId,
    present_address: e.presentAddress,
    permanent_address: e.permanentAddress,
    emergency_contact: e.emergencyName || e.emergencyPhone ? { name: e.emergencyName, relation: e.emergencyRelation, phone: e.emergencyPhone } : null,
    notes: e.notes,
    ...(withPayment
      ? {
          payment: {
            method: e.paymentMethod,
            bank_name: e.bankName,
            bank_branch: e.bankBranch,
            bank_account_name: e.bankAccountName,
            bank_account_no: e.bankAccountNo,
            bank_routing_no: e.bankRoutingNo,
            wallet_provider: e.walletProvider,
            wallet_number: e.walletNumber,
          },
        }
      : {}),
  };
}

export async function loadEmployee(db: Database, id: number): Promise<EmployeeJoined | null> {
  const [row] = await selectEmployeeRows(db).where(eq(employees.id, id)).limit(1);
  return row ?? null;
}

/* ------------------------------------------------------------------ */
/* Punches                                                              */
/* ------------------------------------------------------------------ */

export interface PunchOut {
  id: number;
  punched_at: string | null;
  device_time: string;
  device_user_id: string;
  employee: { id: number; code: string; name: string } | null;
  device: { serial: string; name: string | null };
  verify_mode: string | null;
  attend_status: string | null;
  has_photo: boolean;
  received_at: string;
}

export async function listPunches(
  db: Database,
  q: { from?: Date; to?: Date; employeeId?: number; deviceSerial?: string; after?: number; limit: number },
): Promise<PunchOut[]> {
  const where: SQL[] = [];
  if (q.from) where.push(gte(punches.punchedAt, q.from));
  if (q.to) where.push(lte(punches.punchedAt, q.to));
  if (q.after) where.push(gt(punches.id, q.after));
  if (q.deviceSerial) where.push(eq(devices.serial, q.deviceSerial));
  if (q.employeeId) {
    const [e] = await db.select({ d: employees.deviceUserId }).from(employees).where(eq(employees.id, q.employeeId));
    if (!e?.d) return [];
    where.push(eq(punches.deviceUserId, e.d));
  }
  const rows = await db
    .select({ p: punches, serial: devices.serial, deviceName: devices.name, empId: employees.id, empCode: employees.code, empName: employees.nameEn })
    .from(punches)
    .innerJoin(devices, eq(devices.id, punches.deviceId))
    .leftJoin(employees, eq(employees.deviceUserId, punches.deviceUserId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(asc(punches.id))
    .limit(q.limit);
  return rows.map((r) => ({
    id: r.p.id,
    punched_at: r.p.punchedAt?.toISOString() ?? null,
    device_time: r.p.rawTime,
    device_user_id: r.p.deviceUserId,
    employee: r.empId === null ? null : { id: r.empId, code: r.empCode!, name: r.empName! },
    device: { serial: r.serial, name: r.deviceName },
    verify_mode: r.p.verifyMode,
    attend_status: r.p.attendStatus,
    has_photo: r.p.hasPhoto,
    received_at: r.p.receivedAt.toISOString(),
  }));
}

/* ------------------------------------------------------------------ */
/* Attendance                                                           */
/* ------------------------------------------------------------------ */

export const employeeRef = (e: Pick<AttendanceEmployee, "id" | "code" | "nameEn">) => ({ id: e.id, code: e.code, name: e.nameEn });

export function dayOut(employee: AttendanceEmployee, d: DayResult) {
  return {
    date: d.date,
    employee: { ...employeeRef(employee), branch: employee.branch, department: employee.department },
    status: d.status,
    day_kind: d.kind,
    shift: d.kind === "not_employed" ? null : d.shiftName,
    expected_in: d.expectedIn,
    expected_out: d.expectedOut,
    in: d.in,
    out: d.out,
    worked_minutes: d.workedMinutes,
    away_minutes: d.awayMinutes,
    late_minutes: d.lateMinutes,
    early_leave_minutes: d.earlyLeaveMinutes,
    overtime_minutes: d.overtimeMinutes,
    late: d.late,
    early_leave: d.earlyLeave,
    half_day: d.halfDay,
    missed_punch: d.missedPunch,
    still_in: d.stillIn,
    has_manual_punch: d.manual,
    has_portal_punch: d.portal,
    holiday: d.holidayName,
    leave: d.leave ? { request_id: d.leave.requestId, type: d.leave.name, code: d.leave.code, paid: d.leave.paid, half: d.leave.half } : null,
    // Punches go in and out by turn: the first is in, the second out, and so on.
    punches: d.punches.map((p, i) => ({ at: p.at, manual: p.manual, portal: p.portal, direction: i % 2 === 0 ? "in" : "out" })),
  };
}

export function totalsOut(t: Totals) {
  return {
    scheduled_days: t.scheduled,
    present_days: t.present,
    late_days: t.late,
    half_days: t.halfDay,
    absent_days: t.absent,
    off_days: t.off,
    holidays: t.holiday,
    worked_off_days: t.workedOff,
    missed_punch_days: t.missedPunch,
    early_leave_days: t.earlyLeave,
    leave_days: t.leave,
    paid_leave_days: t.paidLeave,
    unpaid_leave_days: t.unpaidLeave,
    worked_minutes: t.workedMinutes,
    away_minutes: t.awayMinutes,
    overtime_minutes: t.overtimeMinutes,
    late_minutes: t.lateMinutes,
    early_leave_minutes: t.earlyLeaveMinutes,
  };
}

/* ------------------------------------------------------------------ */
/* Leave                                                                */
/* ------------------------------------------------------------------ */

export async function listLeaveRequests(
  db: Database,
  q: { ids?: number[]; status?: string; employeeId?: number; from?: string; to?: string; after?: number; limit: number },
) {
  const where: SQL[] = [];
  if (q.ids) where.push(inArray(leaveRequests.id, q.ids));
  if (q.status && q.status !== "all") where.push(eq(leaveRequests.status, q.status as "pending"));
  if (q.employeeId) where.push(eq(leaveRequests.employeeId, q.employeeId));
  // Leave that overlaps the period.
  if (q.from) where.push(gte(leaveRequests.toDate, q.from));
  if (q.to) where.push(lte(leaveRequests.fromDate, q.to));
  if (q.after) where.push(gt(leaveRequests.id, q.after));
  const rows = await db
    .select({ r: leaveRequests, code: employees.code, name: employees.nameEn, type: leaveTypes.name, typeCode: leaveTypes.code, paid: leaveTypes.paid })
    .from(leaveRequests)
    .innerJoin(employees, eq(employees.id, leaveRequests.employeeId))
    .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(asc(leaveRequests.id))
    .limit(q.limit);
  return rows.map(({ r, ...x }) => ({
    id: r.id,
    employee: { id: r.employeeId, code: x.code, name: x.name },
    leave_type: { id: r.leaveTypeId, name: x.type, code: x.typeCode, paid: x.paid },
    from: r.fromDate,
    to: r.toDate,
    half_day: r.halfDay,
    days: r.days,
    reason: r.reason,
    status: r.status,
    waiting_for_manager: r.status === "pending" && r.needsManager && !r.managerAt,
    requested_by: r.requestedByName,
    requested_at: r.requestedAt.toISOString(),
    manager_decision: r.managerAt ? { by: r.managerByName, at: r.managerAt.toISOString() } : null,
    decided_by: r.decidedByName,
    decided_at: r.decidedAt?.toISOString() ?? null,
    decision_note: r.decisionNote,
  }));
}

export async function leaveRequestOut(db: Database, id: number) {
  return (await listLeaveRequests(db, { ids: [id], limit: 1 }))[0] ?? null;
}

/* ------------------------------------------------------------------ */
/* Payroll                                                              */
/* ------------------------------------------------------------------ */

export async function listPayrollRuns(db: Database) {
  const rows = await db
    .select({
      run: payrollRuns,
      people: sql<number>`count(${payslips.id})::int`,
      net: sql<number>`coalesce(sum(${payslips.net}) filter (where not ${payslips.held}), 0)::float8`,
      earnings: sql<number>`coalesce(sum(${payslips.earnings}) filter (where not ${payslips.held}), 0)::float8`,
      deductions: sql<number>`coalesce(sum(${payslips.deductions}) filter (where not ${payslips.held}), 0)::float8`,
    })
    .from(payrollRuns)
    .leftJoin(payslips, eq(payslips.runId, payrollRuns.id))
    .groupBy(payrollRuns.id)
    .orderBy(desc(payrollRuns.month));
  return rows.map((r) => payrollRunOut(r.run, r));
}

export function payrollRunOut(run: typeof payrollRuns.$inferSelect, totals: { people: number; net: number; earnings: number; deductions: number }) {
  return {
    id: run.id,
    month: run.month,
    status: run.status,
    people: totals.people,
    total_earnings: totals.earnings,
    total_deductions: totals.deductions,
    total_net: totals.net,
    calculated_at: run.calculatedAt.toISOString(),
    finalized_at: run.finalizedAt?.toISOString() ?? null,
    finalized_by: run.finalizedBy,
  };
}

export async function payrollRunSummary(db: Database, runId: number) {
  return (await listPayrollRuns(db)).find((r) => r.id === runId) ?? null;
}

export async function listPayslips(db: Database, runId: number, employeeId?: number) {
  const rows = await db
    .select({ s: payslips })
    .from(payslips)
    .where(employeeId ? and(eq(payslips.runId, runId), eq(payslips.employeeId, employeeId)) : eq(payslips.runId, runId))
    .orderBy(asc(payslips.id));
  return rows.map(({ s }) => ({
    id: s.id,
    employee: { id: s.employeeId, code: s.data.employee.code, name: s.data.employee.nameEn, designation: s.data.employee.designation, department: s.data.employee.department, branch: s.data.employee.branch },
    held: s.held,
    gross_monthly: s.data.monthlyGross,
    basic: s.data.basic,
    earnings: s.earnings,
    deductions: s.deductions,
    net: s.net,
    employer_pf: s.data.employerPf,
    overtime_minutes: s.data.overtimeMinutes,
    days: {
      in_month: s.data.days.inMonth,
      employed: s.data.days.employed,
      scheduled: s.data.days.scheduled,
      present: s.data.days.present,
      absent: s.data.days.absent,
      paid_leave: s.data.days.paidLeave,
      unpaid_leave: s.data.days.unpaidLeave,
      late: s.data.days.late,
      holidays: s.data.days.holidays,
      off: s.data.days.off,
    },
    lines: s.data.lines.map((l) => ({ key: l.key, name: l.name, kind: l.kind, amount: l.amount, detail: l.detail ?? null })),
    payment: {
      method: s.data.payment.method,
      bank_name: s.data.payment.bankName,
      bank_account_no: s.data.payment.accountNo,
      bank_routing_no: s.data.payment.routingNo,
      wallet_provider: s.data.payment.walletProvider,
      wallet_number: s.data.payment.walletNumber,
    },
  }));
}

/* ------------------------------------------------------------------ */
/* Devices                                                              */
/* ------------------------------------------------------------------ */

export function deviceOut(d: { serial: string; name: string | null; status: string; branchId: number | null; terminalType: string | null; lastSeenAt: Date | null }, online: boolean) {
  return {
    serial: d.serial,
    name: d.name,
    status: d.status,
    online,
    branch_id: d.branchId,
    model: d.terminalType,
    last_seen_at: d.lastSeenAt?.toISOString() ?? null,
  };
}

/** Escape a search term for ILIKE. */
export const likePattern = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function employeeSearch(term: string): SQL {
  const like = likePattern(term);
  return or(ilike(employees.nameEn, like), ilike(employees.nameBn, like), ilike(employees.code, like), eq(employees.deviceUserId, term), ilike(employees.phone, like), ilike(employees.email, like))!;
}
