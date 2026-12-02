/**
 * Email and SMS alerts: leave requests and decisions, payslips, a daily summary,
 * "not in yet" messages to employees, and devices that went offline.
 *
 * Each message has a key; the log refuses a second message with the same key,
 * channel and recipient, so a restart or a retried request never sends twice.
 */

import { and, eq, inArray, ne, sql } from "drizzle-orm";
import nodemailer from "nodemailer";
import { computeAttendance, companyTimeZone } from "../attendance/service.js";
import { dayKeyOf } from "../attendance/time.js";
import type { Database } from "../db/index.js";
import {
  companySettings,
  devices,
  employees,
  leaveRequests,
  leaveTypes,
  notificationLog,
  notificationSettings,
  payrollRuns,
  payslips,
  users,
} from "../db/schema.js";
import type { AppContext } from "../http/context.js";
import { decryptSetting } from "./secret.js";

export type NotificationSettings = typeof notificationSettings.$inferSelect;

export type NotifyEvent =
  | { type: "leave_requested"; requestId: number }
  | { type: "leave_manager_approved"; requestId: number }
  | { type: "leave_decided"; requestId: number }
  | { type: "payslips_ready"; runId: number };

interface Message {
  key: string;
  channel: "email" | "sms";
  to: string;
  subject: string;
  text: string;
}

type Ctx = Pick<AppContext, "db" | "logger" | "adminToken"> & Partial<Pick<AppContext, "gateway">>;

/** Replaced in tests to catch messages instead of sending them. */
export const transport: { send: ((m: Message, settings: NotificationSettings, secret: string) => Promise<void>) | null } = { send: null };

export async function getNotificationSettings(db: Database): Promise<NotificationSettings> {
  const [row] = await db.select().from(notificationSettings).where(eq(notificationSettings.id, 1));
  if (row) return row;
  await db.insert(notificationSettings).values({ id: 1 }).onConflictDoNothing();
  return (await db.select().from(notificationSettings).where(eq(notificationSettings.id, 1)))[0]!;
}

const realAddress = (email: string | null | undefined) => (email && email.includes("@") && !email.endsWith(".invalid") ? email : null);

/** Bangladeshi mobile numbers to 8801XXXXXXXXX, which gateways expect. Null if it does not look like one. */
export function smsNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d]/g, "");
  if (/^01\d{9}$/.test(digits)) return `88${digits}`;
  if (/^8801\d{9}$/.test(digits)) return digits;
  if (/^\d{10,15}$/.test(digits) && phone.trim().startsWith("+")) return digits;
  return null;
}

async function sendOne(m: Message, settings: NotificationSettings, secret: string): Promise<void> {
  if (transport.send) return transport.send(m, settings, secret);
  if (m.channel === "email") {
    const mailer = nodemailer.createTransport({
      host: settings.smtpHost!,
      port: settings.smtpPort,
      secure: settings.smtpSecure,
      auth: settings.smtpUser ? { user: settings.smtpUser, pass: decryptSetting(settings.smtpPasswordEnc, secret) ?? "" } : undefined,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
    await mailer.sendMail({ from: settings.fromAddress!, to: m.to, subject: m.subject, text: m.text });
    return;
  }
  const template = decryptSetting(settings.smsUrlEnc, secret);
  if (!template) throw new Error("The SMS gateway link could not be read. Enter it again in Settings.");
  const url = template.replaceAll("{to}", encodeURIComponent(m.to)).replaceAll("{message}", encodeURIComponent(m.text));
  const res = await fetch(url, { method: settings.smsMethod, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`The SMS gateway answered ${res.status}.`);
}

/** Send messages that have not been sent before. Never throws. */
export async function deliver(ctx: Ctx, messages: Message[], settings?: NotificationSettings): Promise<number> {
  const s = settings ?? (await getNotificationSettings(ctx.db));
  let sent = 0;
  for (const m of messages) {
    if (m.channel === "email" && (!s.emailEnabled || !s.smtpHost || !s.fromAddress)) continue;
    if (m.channel === "sms" && (!s.smsEnabled || !s.smsUrlEnc)) continue;
    try {
      const [row] = await ctx.db
        .insert(notificationLog)
        .values({ key: m.key, channel: m.channel, to: m.to, subject: m.subject, status: "sent" })
        .onConflictDoNothing()
        .returning({ id: notificationLog.id });
      if (!row) continue; // already sent
      try {
        await sendOne(m, s, ctx.adminToken);
        sent++;
      } catch (err) {
        await ctx.db
          .update(notificationLog)
          .set({ status: "failed", error: (err as Error).message.slice(0, 500) })
          .where(eq(notificationLog.id, row.id));
        ctx.logger.warn({ err, channel: m.channel, key: m.key }, "notification failed");
      }
    } catch (err) {
      ctx.logger.error({ err }, "could not log notification");
    }
  }
  return sent;
}

/** Owners, admins and HR who can receive email. */
async function staffAddresses(db: Database): Promise<string[]> {
  const rows = await db
    .select({ email: users.email })
    .from(users)
    .where(and(eq(users.active, true), inArray(users.role, ["owner", "admin", "hr"])));
  return rows.map((r) => realAddress(r.email)).filter((e): e is string => !!e);
}

async function managerAddresses(db: Database): Promise<string[]> {
  const rows = await db
    .select({ email: users.email })
    .from(users)
    .where(and(eq(users.active, true), inArray(users.role, ["owner", "admin"])));
  return rows.map((r) => realAddress(r.email)).filter((e): e is string => !!e);
}

/** An employee's email (profile or portal account) and SMS number. */
async function employeeContacts(db: Database, employeeId: number) {
  const [emp] = await db.select({ email: employees.email, phone: employees.phone, nameEn: employees.nameEn }).from(employees).where(eq(employees.id, employeeId));
  const [account] = await db.select({ email: users.email }).from(users).where(eq(users.employeeId, employeeId));
  return { name: emp?.nameEn ?? "", email: realAddress(emp?.email) ?? realAddress(account?.email), sms: smsNumber(emp?.phone) };
}

function toContacts(key: string, subject: string, text: string, c: { email: string | null; sms: string | null }, smsText = text): Message[] {
  const out: Message[] = [];
  if (c.email) out.push({ key, channel: "email", to: c.email, subject, text });
  if (c.sms) out.push({ key, channel: "sms", to: c.sms, subject, text: smsText });
  return out;
}

const when = (r: { fromDate: string; toDate: string; halfDay: string | null }) =>
  r.fromDate === r.toDate ? `${r.fromDate}${r.halfDay ? ` (${r.halfDay === "first" ? "morning" : "afternoon"})` : ""}` : `${r.fromDate} to ${r.toDate}`;

/** Work out who to tell about an event and tell them. Runs in the background; never throws. */
export async function notify(ctx: Ctx, event: NotifyEvent): Promise<void> {
  try {
    const settings = await getNotificationSettings(ctx.db);
    if (!settings.emailEnabled && !settings.smsEnabled) return;
    const [company] = await ctx.db.select({ name: companySettings.name }).from(companySettings).limit(1);
    const sign = `\n\n${company?.name ?? "OpenTipsoi"}`;

    if (event.type === "payslips_ready") {
      if (!settings.payslipAlerts) return;
      const [run] = await ctx.db.select().from(payrollRuns).where(eq(payrollRuns.id, event.runId));
      if (!run || run.status !== "final") return;
      const rows = await ctx.db
        .select({ employeeId: payslips.employeeId })
        .from(payslips)
        .innerJoin(users, and(eq(users.employeeId, payslips.employeeId), eq(users.active, true)))
        .where(and(eq(payslips.runId, run.id), eq(payslips.held, false)));
      const messages: Message[] = [];
      for (const r of rows) {
        const c = await employeeContacts(ctx.db, r.employeeId);
        messages.push(
          ...toContacts(`payslip:${run.month}:${r.employeeId}`, `Your payslip for ${run.month}`, `Dear ${c.name}, your payslip for ${run.month} is ready. Sign in to the employee portal to see it.${sign}`, c, `Your payslip for ${run.month} is ready in the employee portal.`),
        );
      }
      await deliver(ctx, messages, settings);
      return;
    }

    if (!settings.leaveAlerts) return;
    const [row] = await ctx.db
      .select({ request: leaveRequests, type: leaveTypes.name, employee: employees.nameEn, managerId: employees.managerId })
      .from(leaveRequests)
      .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
      .innerJoin(employees, eq(employees.id, leaveRequests.employeeId))
      .where(eq(leaveRequests.id, event.requestId));
    if (!row) return;
    const r = row.request;
    const summary = `${row.employee}: ${r.days} day${r.days === 1 ? "" : "s"} of ${row.type}, ${when(r)}.${r.reason ? ` Reason: ${r.reason}` : ""}`;

    if (event.type === "leave_requested") {
      if (r.needsManager && row.managerId) {
        const m = await employeeContacts(ctx.db, row.managerId);
        await deliver(ctx, toContacts(`leave:${r.id}:asked`, `Leave request from ${row.employee}`, `${summary}\n\nApprove or reject it in the employee portal, under My team.${sign}`, m, `Leave request: ${summary} Open the portal to approve.`), settings);
      } else {
        const staff = await staffAddresses(ctx.db);
        await deliver(ctx, staff.map((to) => ({ key: `leave:${r.id}:asked`, channel: "email" as const, to, subject: `Leave request from ${row.employee}`, text: `${summary}\n\nApprove or reject it in OpenTipsoi under Leave.${sign}` })), settings);
      }
      return;
    }
    if (event.type === "leave_manager_approved") {
      const staff = await staffAddresses(ctx.db);
      await deliver(ctx, staff.map((to) => ({ key: `leave:${r.id}:manager`, channel: "email" as const, to, subject: `Leave for ${row.employee} needs HR approval`, text: `${summary}\n\n${r.managerByName} approved it as line manager. Approve or reject it in OpenTipsoi under Leave.${sign}` })), settings);
      return;
    }
    if (event.type === "leave_decided") {
      if (r.status !== "approved" && r.status !== "rejected") return;
      const c = await employeeContacts(ctx.db, r.employeeId);
      const verdict = r.status === "approved" ? "approved" : "not approved";
      const note = r.decisionNote ? ` Note: ${r.decisionNote}` : "";
      await deliver(ctx, toContacts(`leave:${r.id}:${r.status}`, `Your leave was ${verdict}`, `Dear ${c.name}, your ${row.type} for ${when(r)} was ${verdict} by ${r.decidedByName}.${note}${sign}`, c, `Your ${row.type} for ${when(r)} was ${verdict}.${note}`), settings);
    }
  } catch (err) {
    ctx.logger.error({ err, event }, "could not send notifications");
  }
}

/* ------------------------------------------------------------------ */
/* Scheduled alerts                                                     */
/* ------------------------------------------------------------------ */

/** One pass of the scheduled alerts. `now` is injectable for tests. */
export async function runScheduledAlerts(ctx: Ctx, now = new Date()): Promise<void> {
  const settings = await getNotificationSettings(ctx.db);
  if (!settings.emailEnabled && !settings.smsEnabled) return;
  const tz = await companyTimeZone(ctx.db);
  const today = dayKeyOf(now, tz);
  const hhmm = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  const [company] = await ctx.db.select({ name: companySettings.name }).from(companySettings).limit(1);
  const sign = `\n\n${company?.name ?? "OpenTipsoi"}`;

  const needToday = (settings.digestTime && hhmm >= settings.digestTime) || settings.absentAlertMinutes;
  const attendance = needToday ? await computeAttendance(ctx.db, { from: today, to: today, now }) : null;

  if (attendance && settings.absentAlertMinutes) {
    const messages: Message[] = [];
    for (const person of attendance.employees) {
      const day = attendance.days.get(person.id)?.[0];
      if (!day || day.kind !== "work" || day.status !== "not_in_yet" || day.leave || !day.expectedIn) continue;
      if (now.getTime() < Date.parse(day.expectedIn) + settings.absentAlertMinutes * 60_000) continue;
      const c = await employeeContacts(ctx.db, person.id);
      messages.push(
        ...toContacts(
          `absent:${today}:${person.id}`,
          "You have not punched in today",
          `Dear ${c.name}, there is no punch-in for you today (shift started ${new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(day.expectedIn))}). If you are on duty elsewhere or unwell, tell your manager or HR.${sign}`,
          c,
          `No punch-in for you today yet. If you are away, please tell your manager or HR.`,
        ),
      );
    }
    await deliver(ctx, messages, settings);
  }

  if (attendance && settings.digestTime && hhmm >= settings.digestTime) {
    const rows = attendance.employees.map((e) => ({ e, d: attendance.days.get(e.id)?.[0] })).filter((r) => r.d && r.d.kind !== "not_employed");
    const pick = (test: (d: NonNullable<(typeof rows)[number]["d"]>) => boolean) => rows.filter((r) => test(r.d!)).map((r) => r.e.nameEn);
    const late = pick((d) => d.late);
    const notIn = pick((d) => d.status === "not_in_yet" || d.status === "absent");
    const onLeave = pick((d) => d.status === "leave");
    const present = pick((d) => d.status === "present" || d.status === "late" || d.status === "half_day");
    const list = (names: string[]) => (names.length ? names.join(", ") : "none");
    const text = [
      `Attendance on ${today} at ${hhmm}:`,
      `Present: ${present.length}`,
      `Late (${late.length}): ${list(late)}`,
      `Not in (${notIn.length}): ${list(notIn)}`,
      `On leave (${onLeave.length}): ${list(onLeave)}`,
    ].join("\n");
    const staff = await staffAddresses(ctx.db);
    await deliver(ctx, staff.map((to) => ({ key: `digest:${today}`, channel: "email" as const, to, subject: `Attendance today: ${present.length} present, ${notIn.length} not in`, text: text + sign })), settings);
  }

  if (settings.deviceOfflineMinutes && ctx.gateway) {
    const online = new Set(ctx.gateway.onlineSerials());
    const cutoff = new Date(now.getTime() - settings.deviceOfflineMinutes * 60_000);
    const list = await ctx.db
      .select()
      .from(devices)
      .where(and(eq(devices.status, "approved"), ne(devices.serial, ""), sql`${devices.lastSeenAt} is not null`));
    const messages: Message[] = [];
    const to = await managerAddresses(ctx.db);
    for (const d of list) {
      if (online.has(d.serial) || !d.lastSeenAt || d.lastSeenAt > cutoff) continue;
      const name = d.name ?? d.serial;
      for (const address of to) {
        messages.push({
          key: `offline:${d.serial}:${d.lastSeenAt.toISOString()}`,
          channel: "email",
          to: address,
          subject: `Device offline: ${name}`,
          text: `${name} (${d.serial}) has not been connected since ${d.lastSeenAt.toISOString().replace("T", " ").slice(0, 16)} UTC. Punches are kept on the device and arrive when it reconnects. Check its power and network.${sign}`,
        });
      }
    }
    await deliver(ctx, messages, settings);
  }
}

/** Check scheduled alerts every minute. */
export function startNotifier(ctx: Ctx): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    runScheduledAlerts(ctx)
      .catch((err) => ctx.logger.error({ err }, "scheduled alerts failed"))
      .finally(() => {
        running = false;
      });
  }, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}

