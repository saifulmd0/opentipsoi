import { sql } from "drizzle-orm";
import {
  bigserial,
  date,
  jsonb,
  bigint,
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export const devices = pgTable("devices", {
  id: serial("id").primaryKey(),
  serial: text("serial").notNull().unique(),
  name: text("name"),
  /** Employees of this branch are expected on this device. */
  branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
  /** pending: seen but not trusted yet; approved: may log in; blocked: always refused. */
  status: text("status", { enum: ["pending", "approved", "blocked"] }).notNull().default("pending"),
  terminalType: text("terminal_type"),
  /** sha256 of the token we issued at Register. The token itself is never stored. */
  tokenHash: text("token_hash"),
  /** Communication password set in the device menu, if the admin entered it here. */
  commPassword: text("comm_password"),
  /** Firmware quirk escape hatch: accept the serial number as Login token. Off by default. */
  allowSerialAsToken: boolean("allow_serial_as_token").notNull().default(false),
  /** Comma-separated IPs or CIDR ranges the device may connect from. Empty = any. */
  allowedIps: text("allowed_ips"),
  /** Minutes east of UTC the device clock runs in (360 = Asia/Dhaka). */
  utcOffsetMinutes: integer("utc_offset_minutes").notNull().default(360),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  lastRemoteAddress: text("last_remote_address"),
  lastDeviceTime: text("last_device_time"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One row per attendance punch (TimeLog / TimeLog_v2) exactly as the device reported it. */
export const punches = pgTable(
  "punches",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    deviceId: integer("device_id").notNull().references(() => devices.id),
    deviceLogId: bigint("device_log_id", { mode: "number" }),
    deviceUserId: text("device_user_id").notNull(),
    /** Null only if the device sent a timestamp we could not parse; rawTime keeps the original. */
    punchedAt: timestamp("punched_at", { withTimezone: true }),
    rawTime: text("raw_time").notNull(),
    verifyMode: text("verify_mode"),
    attendStatus: text("attend_status"),
    rawAttendStatus: text("raw_attend_status"),
    apStat: text("ap_stat"),
    jobCode: integer("job_code"),
    hasPhoto: boolean("has_photo").notNull().default(false),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A device re-sends a log it never got an ack for; the same LogID + time must not count twice.
    unique("punches_device_log_unique").on(t.deviceId, t.deviceLogId, t.rawTime).nullsNotDistinct(),
    index("punches_user_time_idx").on(t.deviceUserId, t.punchedAt),
    index("punches_time_idx").on(t.punchedAt),
  ],
);

export const punchPhotos = pgTable("punch_photos", {
  punchId: bigint("punch_id", { mode: "number" })
    .primaryKey()
    .references(() => punches.id, { onDelete: "cascade" }),
  data: bytea("data").notNull(),
});

/** Management events (AdminLog / AdminLog_v2): menu entry, enrollments, deletions, settings changes. */
export const deviceAdminLogs = pgTable(
  "device_admin_logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    deviceId: integer("device_id").notNull().references(() => devices.id),
    deviceLogId: bigint("device_log_id", { mode: "number" }),
    adminUserId: text("admin_user_id"),
    targetUserId: text("target_user_id"),
    action: text("action").notNull(),
    stat: integer("stat"),
    loggedAt: timestamp("logged_at", { withTimezone: true }),
    rawTime: text("raw_time").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("admin_logs_device_log_unique").on(t.deviceId, t.deviceLogId, t.rawTime).nullsNotDistinct()],
);

/**
 * Our copy of the users enrolled on each device, refreshed whenever the device
 * comes online or a user is changed through OpenTipsoi. PINs are never stored.
 */
export const deviceUsers = pgTable(
  "device_users",
  {
    deviceId: integer("device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    name: text("name").notNull().default(""),
    privilege: text("privilege").notNull().default("User"),
    enabled: boolean("enabled").notNull().default(true),
    card: text("card"),
    hasPassword: boolean("has_password").notNull().default(false),
    fingers: integer("fingers").array().notNull().default(sql`'{}'::integer[]`),
    faceEnrolled: boolean("face_enrolled").notNull().default(false),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.deviceId, t.userId] })],
);

/* ------------------------------------------------------------------ */
/* Phase 1: accounts, company structure, employees, activity log       */
/* ------------------------------------------------------------------ */

/** How times of day are written. */
export const TIME_FORMATS = ["12h", "24h"] as const;
/** Punching from the employee portal: not allowed, waits for approval, or counts at once. */
export const PORTAL_PUNCH_MODES = ["off", "approval", "auto"] as const;
export type PortalPunchMode = (typeof PORTAL_PUNCH_MODES)[number];
export type TimeFormat = (typeof TIME_FORMATS)[number];

/** Single row (id = 1) with company-wide settings. */
export const companySettings = pgTable("company_settings", {
  id: integer("id").primaryKey().default(1),
  name: text("name").notNull().default("My company"),
  timeZone: text("time_zone").notNull().default("Asia/Dhaka"),
  /** How times are shown: "12h" (9:30 PM) or "24h" (21:30). */
  timeFormat: text("time_format", { enum: TIME_FORMATS }).notNull().default("12h"),
  /** Employees can punch from their portal when a device cannot be used. */
  portalPunch: text("portal_punch", { enum: PORTAL_PUNCH_MODES }).notNull().default("approval"),
  /** Time out between punches during the day (11:00 out, 12:00 back) is not counted as worked. */
  deductTimeAway: boolean("deduct_time_away").notNull().default(true),
  /** Owners, admins and HR must turn on two-step sign-in before they can use OpenTipsoi. */
  requireStaffTwoFactor: boolean("require_staff_two_factor").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Roles of staff accounts, which manage the company. */
export const ROLES = ["owner", "admin", "hr"] as const;
/** Every account role: staff, plus employees who sign in to the self-service portal. */
export const USER_ROLES = [...ROLES, "employee"] as const;
export type Role = (typeof USER_ROLES)[number];

/** People who sign in to OpenTipsoi (not the same as employees). */
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: USER_ROLES }).notNull(),
  active: boolean("active").notNull().default(true),
  /** For employee accounts: whose portal this is. */
  employeeId: integer("employee_id")
    .unique()
    .references((): AnyPgColumn => employees.id, { onDelete: "cascade" }),
  /** Two-step sign-in: base32 secret for an authenticator app, set once confirmed. */
  totpSecret: text("totp_secret"),
  /** The last time-step a code was accepted for, so a code works only once. */
  totpLastStep: bigint("totp_last_step", { mode: "number" }),
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Signed-in browser sessions. The id is the sha256 of the cookie value. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    ip: text("ip"),
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const branches = pgTable("branches", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  address: text("address"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const departments = pgTable("departments", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const designations = pgTable("designations", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const EMPLOYEE_STATUSES = ["active", "left"] as const;
export const GENDERS = ["female", "male", "other"] as const;
export const PAYMENT_METHODS = ["cash", "bank", "mobile"] as const;

export const employees = pgTable(
  "employees",
  {
    id: serial("id").primaryKey(),
    /** The company's own employee number, e.g. "EMP-0101". */
    code: text("code").notNull().unique(),
    /** The number this person uses on every device (1-99999999). Null = not on any device. */
    deviceUserId: text("device_user_id").unique(),
    /** Sent to devices, whose screens cannot show Bangla. */
    nameEn: text("name_en").notNull(),
    nameBn: text("name_bn"),
    phone: text("phone"),
    email: text("email"),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    departmentId: integer("department_id").references(() => departments.id, { onDelete: "set null" }),
    designationId: integer("designation_id").references(() => designations.id, { onDelete: "set null" }),
    joinedOn: date("joined_on"),
    status: text("status", { enum: EMPLOYEE_STATUSES }).notNull().default("active"),
    leftOn: date("left_on"),
    notes: text("notes"),
    gender: text("gender", { enum: GENDERS }),
    dateOfBirth: date("date_of_birth"),
    /** End of probation. */
    confirmedOn: date("confirmed_on"),
    /** Line manager: approves this person's leave before HR does. */
    managerId: integer("manager_id").references((): AnyPgColumn => employees.id, { onDelete: "set null" }),
    nationalId: text("national_id"),
    presentAddress: text("present_address"),
    permanentAddress: text("permanent_address"),
    emergencyName: text("emergency_name"),
    emergencyRelation: text("emergency_relation"),
    emergencyPhone: text("emergency_phone"),
    /** How salary is paid. */
    paymentMethod: text("payment_method", { enum: PAYMENT_METHODS }).notNull().default("cash"),
    bankName: text("bank_name"),
    bankBranch: text("bank_branch"),
    bankAccountName: text("bank_account_name"),
    bankAccountNo: text("bank_account_no"),
    bankRoutingNo: text("bank_routing_no"),
    walletProvider: text("wallet_provider"),
    walletNumber: text("wallet_number"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("employees_branch_idx").on(t.branchId), index("employees_department_idx").on(t.departmentId)],
);

/** Who changed what, for every change made through OpenTipsoi. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    /** Snapshot of who it was, kept even if the account is later removed. */
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    entity: text("entity").notNull(),
    entityId: text("entity_id"),
    details: jsonb("details"),
  },
  (t) => [index("audit_at_idx").on(t.at), index("audit_entity_idx").on(t.entity, t.entityId)],
);

/* ------------------------------------------------------------------ */
/* Phase 2: shifts, rosters, holidays, attendance corrections           */
/* ------------------------------------------------------------------ */

/**
 * A working pattern. Attendance is computed from punches with these rules every
 * time it is viewed. Changing the rules from a date keeps the old ones for earlier
 * days in shift_rule_history.
 */
export const shifts = pgTable(
  "shifts",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull().unique(),
    /** "HH:MM" in the company's time zone. An end before the start means the shift ends the next day. */
    startTime: text("start_time").notNull(),
    endTime: text("end_time").notNull(),
    /** Arriving later than this many minutes after the start counts as late. */
    graceMinutes: integer("grace_minutes").notNull().default(15),
    /** Leaving more than this many minutes before the end counts as leaving early. */
    earlyLeaveGraceMinutes: integer("early_leave_grace_minutes").notNull().default(0),
    /** Working less than this many minutes counts as a half day. Null: no half days. */
    halfDayMinutes: integer("half_day_minutes"),
    /** Punches this many minutes before the start already belong to this day. */
    checkInOpensMinutes: integer("check_in_opens_minutes").notNull().default(240),
    overtime: boolean("overtime").notNull().default(false),
    /** Overtime shorter than this is not counted. */
    overtimeMinimumMinutes: integer("overtime_minimum_minutes").notNull().default(30),
    /** Overtime is rounded down to a multiple of this (0 = exact minutes). */
    overtimeRoundingMinutes: integer("overtime_rounding_minutes").notNull().default(0),
    /** 0 = Sunday … 5 = Friday, 6 = Saturday. */
    weeklyOffDays: integer("weekly_off_days").array().notNull().default(sql`'{5}'::integer[]`),
    /** Used for everyone without a shift of their own. Exactly one shift is the default. */
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("shifts_one_default").on(t.isDefault).where(sql`is_default`)],
);

/** A shift's timing and attendance rules, without its name or default flag. */
export interface ShiftRuleSet {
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

/**
 * A shift's earlier rules. Each row held for the days before `until` (and on or
 * after the previous row's `until`); the shift's own row holds from the last
 * `until` on. Changing a shift's rules from a date keeps past attendance as it was.
 */
export const shiftRuleHistory = pgTable(
  "shift_rule_history",
  {
    id: serial("id").primaryKey(),
    shiftId: integer("shift_id")
      .notNull()
      .references(() => shifts.id, { onDelete: "cascade" }),
    until: date("until").notNull(),
    rules: jsonb("rules").$type<ShiftRuleSet>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("shift_rule_history_unique").on(t.shiftId, t.until)],
);

/** Which shift a person works, from a date on. The latest row on or before a day applies. */
export const employeeShifts = pgTable(
  "employee_shifts",
  {
    id: serial("id").primaryKey(),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    shiftId: integer("shift_id")
      .notNull()
      .references(() => shifts.id, { onDelete: "restrict" }),
    effectiveFrom: date("effective_from").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("employee_shifts_unique").on(t.employeeId, t.effectiveFrom)],
);

/** One-day changes to a person's schedule. A null shift means a day off. */
export const rosterEntries = pgTable(
  "roster_entries",
  {
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    shiftId: integer("shift_id").references(() => shifts.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.employeeId, t.date] }), index("roster_date_idx").on(t.date)],
);

/** Public and company holidays. A null branch means every branch. */
export const holidays = pgTable(
  "holidays",
  {
    id: serial("id").primaryKey(),
    date: date("date").notNull(),
    name: text("name").notNull(),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("holidays_date_branch").on(t.date, t.branchId).nullsNotDistinct(), index("holidays_date_idx").on(t.date)],
);

export const CORRECTION_STATUSES = ["pending", "approved", "rejected"] as const;
/** hand: added by staff for someone. portal: the employee punched from their portal. */
export const CORRECTION_SOURCES = ["hand", "portal"] as const;

/**
 * A punch added by hand (a forgotten punch, work outside the office). It counts
 * in attendance once approved. Owners and admins' own entries are approved at once.
 */
export const attendanceCorrections = pgTable(
  "attendance_corrections",
  {
    id: serial("id").primaryKey(),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull(),
    reason: text("reason").notNull(),
    status: text("status", { enum: CORRECTION_STATUSES }).notNull().default("pending"),
    requestedBy: integer("requested_by").references(() => users.id, { onDelete: "set null" }),
    requestedByName: text("requested_by_name").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedByName: text("decided_by_name"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
    source: text("source", { enum: CORRECTION_SOURCES }).notNull().default("hand"),
    /** Portal punches: where the phone was, if the employee allowed it. */
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    accuracyMeters: integer("accuracy_meters"),
    /** Portal punches: the internet address it came from. */
    ip: text("ip"),
  },
  (t) => [index("corrections_employee_at_idx").on(t.employeeId, t.at), index("corrections_status_idx").on(t.status)],
);

/* ------------------------------------------------------------------ */
/* Phase 3: leave                                                       */
/* ------------------------------------------------------------------ */

export const ACCRUALS = ["yearly", "monthly", "per_worked_days", "none"] as const;

/**
 * A kind of leave and how much of it people get. Every number is a setting: the
 * defaults follow the Bangladesh Labour Act 2006 but must be checked for each company.
 */
export const leaveTypes = pgTable("leave_types", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  /** Short code for reports, e.g. CL, SL, EL. */
  code: text("code").notNull(),
  paid: boolean("paid").notNull().default(true),
  /**
   * yearly: the whole allowance at the start of the year (part of it in the year someone joins);
   * monthly: a twelfth of it after each month worked; per_worked_days: one day for every
   * `workedDaysPerDay` days present; none: no allowance (unpaid or special leave, taken as needed).
   */
  accrual: text("accrual", { enum: ACCRUALS }).notNull().default("yearly"),
  daysPerYear: numeric("days_per_year", { precision: 6, scale: 1, mode: "number" }).notNull().default(0),
  workedDaysPerDay: integer("worked_days_per_day"),
  /** Days of service before this leave can be taken (and starts to build up). */
  eligibleAfterDays: integer("eligible_after_days").notNull().default(0),
  /** Unused days moved to next year, up to this many. 0 = none. */
  carryForwardMax: numeric("carry_forward_max", { precision: 6, scale: 1, mode: "number" }).notNull().default(0),
  /** The balance never grows past this. Null = no limit. */
  maxBalance: numeric("max_balance", { precision: 6, scale: 1, mode: "number" }),
  /** Most days in one application. Null = no limit. */
  maxPerRequest: numeric("max_per_request", { precision: 6, scale: 1, mode: "number" }),
  /** Weekly days off and holidays inside the leave count as leave too (maternity leave). */
  countsOffDays: boolean("counts_off_days").notNull().default(false),
  allowHalfDay: boolean("allow_half_day").notNull().default(true),
  /** Unused days can be paid out when someone leaves. */
  encashable: boolean("encashable").notNull().default(false),
  /** Only for this gender. Null = everyone. */
  gender: text("gender", { enum: GENDERS }),
  /** May be taken with a negative balance (counted as the same leave, owed back). */
  allowNegative: boolean("allow_negative").notNull().default(false),
  active: boolean("active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Opening balances and corrections, added to (or taken from) a year's allowance. */
export const leaveAdjustments = pgTable(
  "leave_adjustments",
  {
    id: serial("id").primaryKey(),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    leaveTypeId: integer("leave_type_id")
      .notNull()
      .references(() => leaveTypes.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
    days: numeric("days", { precision: 6, scale: 1, mode: "number" }).notNull(),
    note: text("note").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("leave_adjustments_emp_idx").on(t.employeeId, t.year)],
);

export const LEAVE_STATUSES = ["pending", "approved", "rejected", "cancelled"] as const;
export const HALF_DAY_PARTS = ["first", "second"] as const;

export const leaveRequests = pgTable(
  "leave_requests",
  {
    id: serial("id").primaryKey(),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    leaveTypeId: integer("leave_type_id")
      .notNull()
      .references(() => leaveTypes.id, { onDelete: "restrict" }),
    fromDate: date("from_date").notNull(),
    toDate: date("to_date").notNull(),
    /** A half day: which half. Only for one-day leave. */
    halfDay: text("half_day", { enum: HALF_DAY_PARTS }),
    /** Leave days, worked out when it was asked for (off days excluded unless the type counts them). */
    days: numeric("days", { precision: 6, scale: 1, mode: "number" }).notNull(),
    reason: text("reason").notNull().default(""),
    /** pending → approved or rejected. Pending or approved leave can be cancelled. */
    status: text("status", { enum: LEAVE_STATUSES }).notNull().default("pending"),
    /** Asked for through the portal by someone with a line manager: the manager approves first. */
    needsManager: boolean("needs_manager").notNull().default(false),
    requestedBy: integer("requested_by").references(() => users.id, { onDelete: "set null" }),
    requestedByName: text("requested_by_name").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    managerBy: integer("manager_by").references(() => users.id, { onDelete: "set null" }),
    managerByName: text("manager_by_name"),
    managerAt: timestamp("manager_at", { withTimezone: true }),
    decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedByName: text("decided_by_name"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
  },
  (t) => [index("leave_requests_emp_idx").on(t.employeeId, t.fromDate), index("leave_requests_status_idx").on(t.status)],
);

/* ------------------------------------------------------------------ */
/* Employee photos and documents                                        */
/* ------------------------------------------------------------------ */

export const employeePhotos = pgTable("employee_photos", {
  employeeId: integer("employee_id")
    .primaryKey()
    .references(() => employees.id, { onDelete: "cascade" }),
  mime: text("mime").notNull(),
  data: bytea("data").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const employeeDocuments = pgTable(
  "employee_documents",
  {
    id: serial("id").primaryKey(),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    data: bytea("data").notNull(),
    uploadedBy: text("uploaded_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("employee_documents_emp_idx").on(t.employeeId)],
);

/* ------------------------------------------------------------------ */
/* Phase 4: payroll                                                     */
/* ------------------------------------------------------------------ */

export const DAY_BASES = ["fixed30", "calendar", "working"] as const;
export const PAY_BASES = ["basic", "gross"] as const;

/**
 * How pay is worked out (single row, id = 1). Every formula is a setting: the
 * defaults follow common practice in Bangladesh and must be checked by an accountant.
 */
export const payrollSettings = pgTable("payroll_settings", {
  id: integer("id").primaryKey().default(1),
  currency: text("currency").notNull().default("BDT"),
  /** One day's pay = (basic or gross) / (30, the days in the month, or the month's working days). */
  dayBasis: text("day_basis", { enum: DAY_BASES }).notNull().default("fixed30"),
  absenceBase: text("absence_base", { enum: PAY_BASES }).notNull().default("basic"),
  /** Take a day's pay off for absent days and unpaid leave. */
  deductAbsence: boolean("deduct_absence").notNull().default(true),
  /** Every this many late days take one day's pay off. Null: lateness is not deducted. */
  latesPerDayDeduction: integer("lates_per_day_deduction"),
  /** Overtime per hour = basic / divisor × multiplier (Labour Act s.108: twice the ordinary rate). */
  overtimeDivisor: numeric("overtime_divisor", { precision: 8, scale: 2, mode: "number" }).notNull().default(208),
  overtimeMultiplier: numeric("overtime_multiplier", { precision: 5, scale: 2, mode: "number" }).notNull().default(2),
  /** Provident fund, percent of basic. 0 = no fund. */
  pfEmployeePercent: numeric("pf_employee_percent", { precision: 5, scale: 2, mode: "number" }).notNull().default(0),
  pfEmployerPercent: numeric("pf_employer_percent", { precision: 5, scale: 2, mode: "number" }).notNull().default(0),
  /** Round every amount to this many taka (1 = whole taka). */
  roundTo: integer("round_to").notNull().default(1),
  /** HR accounts can see and prepare payroll. Otherwise only owners and admins can. */
  hrCanSeePayroll: boolean("hr_can_see_payroll").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const COMPONENT_KINDS = ["earning", "deduction"] as const;
export const COMPONENT_CALCS = ["fixed", "percent_of_basic"] as const;

/** The parts of a salary: basic, house rent, medical, tax and so on. */
export const salaryComponents = pgTable("salary_components", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  code: text("code").notNull().unique(),
  kind: text("kind", { enum: COMPONENT_KINDS }).notNull().default("earning"),
  /** fixed: an amount per person; percent_of_basic: worked out from basic (house rent 50%). */
  calc: text("calc", { enum: COMPONENT_CALCS }).notNull().default("fixed"),
  /** Default amount (fixed) or percent (percent_of_basic) for new salaries. */
  defaultValue: numeric("default_value", { precision: 12, scale: 2, mode: "number" }).notNull().default(0),
  /** Exactly one component is the basic salary. */
  isBasic: boolean("is_basic").notNull().default(false),
  /** Cut for absence and pro-rated for part months. Fixed deductions such as tax are not. */
  prorated: boolean("prorated").notNull().default(true),
  active: boolean("active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export interface SalaryLine {
  componentId: number;
  amount: number;
}

/** A person's salary from a date on. The latest row on or before a day applies. */
export const employeeSalaries = pgTable(
  "employee_salaries",
  {
    id: serial("id").primaryKey(),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    effectiveFrom: date("effective_from").notNull(),
    /** Monthly amount of each component. */
    lines: jsonb("lines").$type<SalaryLine[]>().notNull(),
    /** Earnings added up, kept for lists. */
    gross: numeric("gross", { precision: 12, scale: 2, mode: "number" }).notNull(),
    note: text("note"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("employee_salaries_unique").on(t.employeeId, t.effectiveFrom)],
);

export const LOAN_KINDS = ["advance", "loan"] as const;

/** Salary advances and loans, paid back from salary in monthly instalments. */
export const loans = pgTable(
  "loans",
  {
    id: serial("id").primaryKey(),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: LOAN_KINDS }).notNull().default("advance"),
    amount: numeric("amount", { precision: 12, scale: 2, mode: "number" }).notNull(),
    instalment: numeric("instalment", { precision: 12, scale: 2, mode: "number" }).notNull(),
    /** First month an instalment is taken, "2026-12". */
    startMonth: text("start_month").notNull(),
    givenOn: date("given_on").notNull(),
    note: text("note"),
    /** Closed early by hand (paid in cash or written off). */
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedNote: text("closed_note"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("loans_emp_idx").on(t.employeeId)],
);

export const RUN_STATUSES = ["draft", "final"] as const;

/** One month's payroll. A draft can be recalculated; a final one is locked. */
export const payrollRuns = pgTable("payroll_runs", {
  id: serial("id").primaryKey(),
  month: text("month").notNull().unique(),
  status: text("status", { enum: RUN_STATUSES }).notNull().default("draft"),
  note: text("note"),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  calculatedAt: timestamp("calculated_at", { withTimezone: true }).notNull().defaultNow(),
  finalizedBy: text("finalized_by"),
  finalizedAt: timestamp("finalized_at", { withTimezone: true }),
});

export interface PayslipLine {
  /** Stable key: a component code, or overtime, absence, late, pf, loan:12, extra:5. */
  key: string;
  name: string;
  kind: "earning" | "deduction";
  amount: number;
  /** How it was worked out, e.g. "2 days × 450.00". */
  detail?: string;
  loanId?: number;
  extraId?: number;
}

/** Everything a payslip shows, frozen when the run is made final. */
export interface PayslipData {
  employee: {
    code: string;
    nameEn: string;
    nameBn: string | null;
    designation: string | null;
    department: string | null;
    branch: string | null;
    joinedOn: string | null;
  };
  payment: {
    method: "cash" | "bank" | "mobile";
    bankName: string | null;
    bankBranch: string | null;
    accountName: string | null;
    accountNo: string | null;
    routingNo: string | null;
    walletProvider: string | null;
    walletNumber: string | null;
  };
  /** Days in the month, days employed, and attendance that affects pay. */
  days: {
    inMonth: number;
    employed: number;
    scheduled: number;
    present: number;
    absent: number;
    paidLeave: number;
    unpaidLeave: number;
    late: number;
    holidays: number;
    off: number;
  };
  overtimeMinutes: number;
  monthlyGross: number;
  basic: number;
  lines: PayslipLine[];
  employerPf: number;
  warnings: string[];
}

export const payslips = pgTable(
  "payslips",
  {
    id: serial("id").primaryKey(),
    runId: integer("run_id")
      .notNull()
      .references(() => payrollRuns.id, { onDelete: "cascade" }),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    data: jsonb("data").$type<PayslipData>().notNull(),
    earnings: numeric("earnings", { precision: 12, scale: 2, mode: "number" }).notNull(),
    deductions: numeric("deductions", { precision: 12, scale: 2, mode: "number" }).notNull(),
    net: numeric("net", { precision: 12, scale: 2, mode: "number" }).notNull(),
    /** Left out of this month's pay by hand (e.g. paid separately). */
    held: boolean("held").notNull().default(false),
  },
  (t) => [unique("payslips_run_employee").on(t.runId, t.employeeId)],
);

/** Bonuses, arrears and one-off deductions added to a draft month by hand. Kept when it is recalculated. */
export const payrollExtras = pgTable(
  "payroll_extras",
  {
    id: serial("id").primaryKey(),
    runId: integer("run_id")
      .notNull()
      .references(() => payrollRuns.id, { onDelete: "cascade" }),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind", { enum: COMPONENT_KINDS }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 2, mode: "number" }).notNull(),
    note: text("note"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("payroll_extras_run_idx").on(t.runId)],
);

/* ------------------------------------------------------------------ */
/* Phase 5: notifications                                               */
/* ------------------------------------------------------------------ */

/** Email and SMS settings (single row, id = 1). Passwords and the SMS link are stored encrypted. */
export const notificationSettings = pgTable("notification_settings", {
  id: integer("id").primaryKey().default(1),
  emailEnabled: boolean("email_enabled").notNull().default(false),
  smtpHost: text("smtp_host"),
  smtpPort: integer("smtp_port").notNull().default(587),
  /** true: TLS from the start (port 465); false: STARTTLS when offered (587). */
  smtpSecure: boolean("smtp_secure").notNull().default(false),
  smtpUser: text("smtp_user"),
  smtpPasswordEnc: text("smtp_password_enc"),
  fromAddress: text("from_address"),
  smsEnabled: boolean("sms_enabled").notNull().default(false),
  /** A gateway link with {to} and {message} in it, e.g. most Bangladeshi bulk-SMS services. Encrypted: it holds the API key. */
  smsUrlEnc: text("sms_url_enc"),
  smsMethod: text("sms_method", { enum: ["GET", "POST"] }).notNull().default("GET"),
  /** Leave asked for, approved or rejected. */
  leaveAlerts: boolean("leave_alerts").notNull().default(true),
  /** A payslip is ready when a month is made final. */
  payslipAlerts: boolean("payslip_alerts").notNull().default(true),
  /** Daily summary to staff at this time ("10:00"). Null: off. */
  digestTime: text("digest_time"),
  /** Tell an employee they have not punched in this many minutes after their shift started. Null: off. */
  absentAlertMinutes: integer("absent_alert_minutes"),
  /** Tell owners and admins when a device has been offline this long. Null: off. */
  deviceOfflineMinutes: integer("device_offline_minutes").default(30),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Every message sent or tried. `key` stops the same alert going out twice. */
export const notificationLog = pgTable(
  "notification_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    key: text("key").notNull(),
    channel: text("channel", { enum: ["email", "sms"] }).notNull(),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    status: text("status", { enum: ["sent", "failed"] }).notNull(),
    error: text("error"),
  },
  (t) => [unique("notification_log_key").on(t.key, t.channel, t.to), index("notification_log_at_idx").on(t.at)],
);

/** Single row (id = 1): how OpenTipsoi installs new versions of itself. */
export const updateSettings = pgTable("update_settings", {
  id: integer("id").primaryKey().default(1),
  /** Install new versions on their own, at `installHour` (company time). Off: owners install them. */
  autoInstall: boolean("auto_install").notNull().default(false),
  installHour: integer("install_hour").notNull().default(3),
  /** How many database backups to keep; older ones are deleted after each new backup. */
  backupKeep: integer("backup_keep").notNull().default(14),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ------------------------------------------------------------------ */
/* Integrations: API keys, webhooks and the event feed                  */
/* ------------------------------------------------------------------ */

/** What an API key may do. Each read scope also decides which events the key can see. */
export const API_SCOPES = [
  "employees:read",
  "employees:write",
  "attendance:read",
  "attendance:write",
  "leave:read",
  "leave:write",
  "payroll:read",
  "devices:read",
  "webhooks:manage",
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

/** Keys other software uses to call /api/v1 and /mcp. Only the sha256 of a key is stored. */
export const apiKeys = pgTable("api_keys", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  /** The first characters of the key, shown so people can tell keys apart. */
  prefix: text("prefix").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  scopes: text("scopes").array().notNull(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdByName: text("created_by_name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  lastUsedIp: text("last_used_ip"),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

/** Addresses OpenTipsoi calls when something happens. */
export const webhooks = pgTable("webhooks", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  /** whsec_… signing secret, encrypted with the server key. */
  secretEnc: text("secret_enc").notNull(),
  /** Event types to send, or ["*"] for all. */
  events: text("events").array().notNull(),
  active: boolean("active").notNull().default(true),
  /** Why OpenTipsoi turned it off on its own, if it did. */
  disabledReason: text("disabled_reason"),
  /** Set when it was made through the API by another program (webhooks:manage). */
  apiKeyId: integer("api_key_id").references(() => apiKeys.id, { onDelete: "cascade" }),
  createdByName: text("created_by_name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
});

/** Things that happened, kept for 30 days: sent to webhooks, and readable at /api/v1/events. */
export const integrationEvents = pgTable(
  "integration_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    type: text("type").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
  },
  (t) => [index("integration_events_at_idx").on(t.occurredAt), index("integration_events_type_idx").on(t.type, t.id)],
);

export const DELIVERY_STATUSES = ["pending", "delivered", "failed"] as const;

/** One event on its way to one webhook, with its retries. */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    webhookId: integer("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    eventId: bigint("event_id", { mode: "number" })
      .notNull()
      .references(() => integrationEvents.id, { onDelete: "cascade" }),
    status: text("status", { enum: DELIVERY_STATUSES }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    responseStatus: integer("response_status"),
    responseBody: text("response_body"),
    error: text("error"),
    durationMs: integer("duration_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("webhook_deliveries_due_idx").on(t.status, t.nextAttemptAt), index("webhook_deliveries_hook_idx").on(t.webhookId, t.id)],
);

/* ------------------------------------------------------------------ */
/* Push alerts: notifications on phones and computers, app open or not */
/* ------------------------------------------------------------------ */

/** This server's own key pair for Web Push (VAPID), made the first time it is needed. One row. */
export const pushKeys = pgTable("push_keys", {
  id: integer("id").primaryKey().default(1),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A browser or installed app that asked for punch alerts, for one staff account. */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Where the browser's push service takes the alerts. */
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    /** Language of the alerts on this device. */
    lang: text("lang", { enum: ["en", "bn"] }).notNull().default("en"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId)],
);
