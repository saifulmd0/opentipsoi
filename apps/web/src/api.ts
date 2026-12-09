export interface Device {
  id: number;
  serial: string;
  name: string | null;
  status: "pending" | "approved" | "blocked";
  branchId: number | null;
  terminalType: string | null;
  allowSerialAsToken: boolean;
  allowedIps: string | null;
  utcOffsetMinutes: number;
  lastSeenAt: string | null;
  lastRemoteAddress: string | null;
  hasCommPassword: boolean;
  online: boolean;
}

export interface Punch {
  id: number;
  deviceId: number;
  deviceLogId: number | null;
  deviceUserId: string;
  userName: string | null;
  userNameBn?: string | null;
  employeeId?: number | null;
  punchedAt: string | null;
  rawTime: string;
  verifyMode: string | null;
  attendStatus: string;
  hasPhoto: boolean;
  receivedAt: string;
  deviceSerial?: string;
}

export interface DeviceUser {
  userId: string;
  name: string;
  privilege: string;
  enabled: boolean;
  card: string | null;
  hasPassword: boolean;
  fingers: number[];
  faceEnrolled: boolean;
  syncedAt: string;
}

export type LiveEvent =
  | { type: "punch"; punch: Punch & { deviceSerial: string } }
  | { type: "portal_punch"; punch: { id: number; employeeId: number; employeeName: string; at: string; status: "pending" | "approved" | "rejected" } }
  | { type: "devices" }
  | { type: "users"; serial: string }
  | { type: "history"; job: HistoryJob }
  | { type: "update"; job: UpdateJob };

export interface UpdateJob {
  version: string;
  state: "running" | "failed" | "restarting";
  step: string;
  error?: string;
  startedAt: string;
}

export interface ReleaseInfo {
  version: string;
  notes: string;
  publishedAt: string | null;
  url: string;
  needsNewImage: boolean;
  minImageVersion: string | null;
}

export interface BackupFile {
  name: string;
  size: number;
  createdAt: string;
}

export interface UpdateStatus {
  currentVersion: string;
  imageVersion: string | null;
  repo: string;
  canInstall: boolean;
  cannotInstallReason: string | null;
  available: ReleaseInfo[];
  checkedAt: string | null;
  checkError: string | null;
  failedVersions: string[];
  settings: { autoInstall: boolean; installHour: number; backupKeep: number };
  job: UpdateJob | null;
  nightlyBackups: boolean;
  backups: BackupFile[];
}

export type StaffRole = "owner" | "admin" | "hr";
export type Role = StaffRole | "employee";

export interface Me {
  id: number;
  /** Null for employee portal accounts without an email. */
  email: string | null;
  name: string;
  role: Role;
  mustChangePassword: boolean;
  employeeId: number | null;
  twoFactor: boolean;
}

export interface AuthStatus {
  needsSetup: boolean;
  user: Me | null;
  company: { name: string; timeZone: string; timeFormat?: "12h" | "24h" };
  /** Staff must turn on two-step sign-in before anything else. */
  twoFactorRequired?: boolean;
}

export interface NamedItem {
  id: number;
  name: string;
  address?: string | null;
}

/** Punching from the employee portal: not allowed, waits for approval, or counts at once. */
export type PortalPunchMode = "off" | "approval" | "auto";

export interface Org {
  company: { name: string; timeZone: string; requireStaffTwoFactor?: boolean; timeFormat?: "12h" | "24h"; portalPunch?: PortalPunchMode; deductTimeAway?: boolean };
  branches: NamedItem[];
  departments: NamedItem[];
  designations: NamedItem[];
}

export interface Employee {
  id: number;
  code: string;
  deviceUserId: string | null;
  nameEn: string;
  nameBn: string | null;
  phone: string | null;
  email: string | null;
  branchId: number | null;
  departmentId: number | null;
  designationId: number | null;
  joinedOn: string | null;
  status: "active" | "left";
  leftOn: string | null;
  notes: string | null;
  branch: string | null;
  department: string | null;
  designation: string | null;
  enrollment?: { devices: number; fingers: number; face: boolean; card: boolean } | null;
}

export type PaymentMethod = "cash" | "bank" | "mobile";

/** One employee's full record, as their page shows it. */
export interface EmployeeDetail extends Employee {
  gender: "female" | "male" | "other" | null;
  dateOfBirth: string | null;
  confirmedOn: string | null;
  managerId: number | null;
  managerName: string | null;
  nationalId: string | null;
  presentAddress: string | null;
  permanentAddress: string | null;
  emergencyName: string | null;
  emergencyRelation: string | null;
  emergencyPhone: string | null;
  paymentMethod: PaymentMethod;
  bankName: string | null;
  bankBranch: string | null;
  bankAccountName: string | null;
  bankAccountNo: string | null;
  bankRoutingNo: string | null;
  walletProvider: string | null;
  walletNumber: string | null;
  photoUpdatedAt: string | null;
  account: { id: number; email: string; active: boolean; lastLoginAt: string | null; mustChangePassword: boolean } | null;
  devices: EmployeeOnDevice[];
}

export interface EmployeeDocument {
  id: number;
  name: string;
  mime: string;
  size: number;
  uploadedBy: string;
  createdAt: string;
}

export interface EmployeeOnDevice {
  serial: string;
  name: string | null;
  online: boolean;
  expected: boolean;
  onDevice: boolean;
  nameOnDevice: string | null;
  fingers: number;
  face: boolean;
  card: string | null;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** Fired when the server says the session is gone, so the app can return to sign-in. */
export const signedOut = new EventTarget();

/** Calls the API with the session cookie. Changes carry a header that blocks cross-site forgery. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = init.method ?? "GET";
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(method !== "GET" ? { "x-opentipsoi": "1" } : {}),
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && data.code === "signed_out") signedOut.dispatchEvent(new Event("signedout"));
    if (data.code === "password_change_required" || data.code === "two_factor_required") signedOut.dispatchEvent(new Event("passwordchange"));
    throw new ApiError(errorMessage(res.status, data), res.status, data.code);
  }
  return data as T;
}

function errorMessage(status: number, data: { error?: string; code?: string; issues?: { message: string }[] }): string {
  if (data.code === "disconnected") return "The device is offline. Changes can be made once it reconnects.";
  if (data.code === "timeout") return "The device did not answer in time. Check its network and try again.";
  if (data.error) {
    const text = data.error.charAt(0).toUpperCase() + data.error.slice(1);
    return /[.!?]$/.test(text) ? text : `${text}.`;
  }
  return `Request failed (${status}).`;
}

/**
 * Read the server's live event stream. EventSource cannot send an Authorization
 * header, so this reads the stream with fetch instead.
 */
export async function readLiveEvents(
  onEvent: (event: LiveEvent) => void,
  signal: AbortSignal,
  onOpen: () => void,
): Promise<void> {
  const res = await fetch("/api/events", { credentials: "same-origin", signal });
  if (!res.ok || !res.body) throw new ApiError("live stream unavailable", res.status);
  onOpen();
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      for (const line of block.split("\n")) {
        if (line.startsWith("data: ")) onEvent(JSON.parse(line.slice(6)) as LiveEvent);
      }
    }
  }
}

/* ---------------- Phase 2: attendance ---------------- */

export interface Shift {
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
  isDefault: boolean;
  people: number;
}

/** A shift's earlier rules, which held for the days before `until`. */
export interface ShiftRuleChange {
  id: number;
  shiftId: number;
  until: string;
  rules: Omit<Shift, "id" | "name" | "isDefault" | "people">;
  createdAt: string;
}

export interface EmployeeShifts {
  history: { id: number; shiftId: number; from: string; name: string; startTime: string; endTime: string }[];
  current: { shiftId: number; name: string; startTime: string; endTime: string; from: string | null; isDefault: boolean } | null;
}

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

export interface DayLeave {
  requestId: number;
  typeId: number;
  name: string;
  code: string;
  paid: boolean;
  half: "first" | "second" | null;
  countsOffDays: boolean;
}

export interface AttendanceDay {
  date: string;
  kind: "work" | "weekly_off" | "holiday" | "not_employed";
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
  awayMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeMinutes: number;
  status: DayStatus;
  late: boolean;
  earlyLeave: boolean;
  halfDay: boolean;
  missedPunch: boolean;
  stillIn: boolean;
  manual: boolean;
  portal: boolean;
}

export interface AttendanceEmployee {
  id: number;
  code: string;
  nameEn: string;
  nameBn: string | null;
  deviceUserId: string | null;
  branch: string | null;
  department: string | null;
  designation: string | null;
}

export interface DayCounts {
  employed: number;
  present: number;
  late: number;
  absent: number;
  notInYet: number;
  off: number;
  workedOff: number;
  missedPunch: number;
  halfDay: number;
  earlyLeave: number;
  stillIn: number;
  onLeave: number;
}

export interface DailyAttendance {
  date: string;
  counts: DayCounts;
  rows: { employee: AttendanceEmployee; day: AttendanceDay }[];
}

export interface Totals {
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
  leave: number;
  paidLeave: number;
  unpaidLeave: number;
  workedMinutes: number;
  awayMinutes: number;
  overtimeMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
}

export interface MonthlyAttendance {
  month: string;
  from: string;
  to: string;
  today: string;
  rows: { employee: AttendanceEmployee; totals: Totals }[];
}

export interface JobCard {
  month: string;
  employee: AttendanceEmployee;
  days: AttendanceDay[];
  totals: Totals;
}

export interface Holiday {
  id: number;
  date: string;
  name: string;
  branchId: number | null;
  branch: string | null;
}

export interface Correction {
  id: number;
  employeeId: number;
  employeeName: string;
  employeeNameBn: string | null;
  employeeCode: string;
  at: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  requestedBy: number | null;
  requestedByName: string;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  source: "hand" | "portal";
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  ip: string | null;
}

export interface Roster {
  dates: string[];
  employees: {
    id: number;
    code: string;
    nameEn: string;
    nameBn: string | null;
    branch: string | null;
    department: string | null;
    days: { date: string; kind: AttendanceDay["kind"]; shiftId: number; shiftName: string; rostered: boolean; holidayName: string | null }[];
  }[];
}

/* ---------------- Leave ---------------- */

export type Accrual = "yearly" | "monthly" | "per_worked_days" | "none";
export type Gender = "female" | "male" | "other";

export interface LeaveType {
  id: number;
  name: string;
  code: string;
  paid: boolean;
  accrual: Accrual;
  daysPerYear: number;
  workedDaysPerDay: number | null;
  eligibleAfterDays: number;
  carryForwardMax: number;
  maxBalance: number | null;
  maxPerRequest: number | null;
  countsOffDays: boolean;
  allowHalfDay: boolean;
  encashable: boolean;
  gender: Gender | null;
  allowNegative: boolean;
  active: boolean;
  sortOrder: number;
  requests?: number;
}

export interface LeaveBalance {
  leaveTypeId: number;
  year: number;
  accrued: number;
  carriedIn: number;
  adjustments: number;
  entitlement: number;
  used: number;
  pending: number;
  available: number | null;
  eligibleFrom: string | null;
}

export interface LeaveBalances {
  year: number;
  asOf: string;
  types: LeaveType[];
  rows: { employee: AttendanceEmployee; balances: LeaveBalance[] }[];
}

export type LeaveStatus = "pending" | "approved" | "rejected" | "cancelled";

export interface LeaveRequest {
  id: number;
  employeeId: number;
  employeeName: string;
  employeeCode: string;
  leaveTypeId: number;
  typeName: string;
  typeCode: string;
  paid: boolean;
  from: string;
  to: string;
  halfDay: "first" | "second" | null;
  days: number;
  reason: string;
  status: LeaveStatus;
  needsManager: boolean;
  requestedBy: number | null;
  requestedByName: string;
  requestedAt: string;
  managerByName: string | null;
  managerAt: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}

export interface LeaveCheck {
  days: number;
  balance: LeaveBalance | null;
  problems: string[];
}

export interface LeaveAdjustment {
  id: number;
  employeeId: number;
  employeeName: string;
  leaveTypeId: number;
  typeName: string;
  year: number;
  days: number;
  note: string;
  createdBy: string;
  createdAt: string;
}

/* ---------------- Payroll ---------------- */

export interface PayrollSettings {
  currency: string;
  dayBasis: "fixed30" | "calendar" | "working";
  absenceBase: "basic" | "gross";
  deductAbsence: boolean;
  latesPerDayDeduction: number | null;
  overtimeDivisor: number;
  overtimeMultiplier: number;
  pfEmployeePercent: number;
  pfEmployerPercent: number;
  roundTo: number;
  hrCanSeePayroll: boolean;
}

export interface SalaryComponent {
  id: number;
  name: string;
  code: string;
  kind: "earning" | "deduction";
  calc: "fixed" | "percent_of_basic";
  defaultValue: number;
  isBasic: boolean;
  prorated: boolean;
  active: boolean;
  sortOrder: number;
}

export interface SalaryLine {
  componentId: number;
  amount: number;
}

export interface EmployeeSalary {
  id: number;
  employeeId: number;
  effectiveFrom: string;
  lines: SalaryLine[];
  gross: number;
  note: string | null;
  createdBy: string;
  createdAt: string;
}

export interface SalaryOverview {
  id: number;
  code: string;
  nameEn: string;
  paymentMethod: PaymentMethod;
  current: EmployeeSalary | null;
  upcoming: EmployeeSalary | null;
}

export interface Loan {
  id: number;
  employeeId: number;
  employeeName: string;
  employeeCode: string;
  kind: "advance" | "loan";
  amount: number;
  instalment: number;
  startMonth: string;
  givenOn: string;
  note: string | null;
  closedAt: string | null;
  closedNote: string | null;
  repaid: number;
  remaining: number;
  createdBy: string;
}

export interface PayrollRun {
  id: number;
  month: string;
  status: "draft" | "final";
  note: string | null;
  createdBy: string;
  createdAt: string;
  calculatedAt: string;
  finalizedBy: string | null;
  finalizedAt: string | null;
  people: number;
  net: number;
}

export interface PayslipLine {
  key: string;
  name: string;
  kind: "earning" | "deduction";
  amount: number;
  detail?: string;
  loanId?: number;
  extraId?: number;
}

export interface PayslipData {
  employee: { code: string; nameEn: string; nameBn: string | null; designation: string | null; department: string | null; branch: string | null; joinedOn: string | null };
  payment: {
    method: PaymentMethod;
    bankName: string | null;
    bankBranch: string | null;
    accountName: string | null;
    accountNo: string | null;
    routingNo: string | null;
    walletProvider: string | null;
    walletNumber: string | null;
  };
  days: { inMonth: number; employed: number; scheduled: number; present: number; absent: number; paidLeave: number; unpaidLeave: number; late: number; holidays: number; off: number };
  overtimeMinutes: number;
  monthlyGross: number;
  basic: number;
  lines: PayslipLine[];
  employerPf: number;
  warnings: string[];
}

export interface Payslip {
  id: number;
  employeeId: number;
  data: PayslipData;
  earnings: number;
  deductions: number;
  net: number;
  held: boolean;
}

export interface PayrollExtra {
  id: number;
  runId: number;
  employeeId: number;
  name: string;
  kind: "earning" | "deduction";
  amount: number;
  note: string | null;
  createdBy: string;
}

export interface PayrollRunDetail {
  run: PayrollRun;
  payslips: Payslip[];
  extras: PayrollExtra[];
  currency: string;
}

export interface HistoryJob {
  serial: string;
  state: "running" | "done" | "stopped" | "failed";
  deviceLogCount: number | null;
  from: string | null;
  read: number;
  saved: number;
  duplicates: number;
  lastLogId: number | null;
  firstTime: string | null;
  lastTime: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}
