import type { TimeCell } from "./xlsx";
/** The company's time zone. Becomes a setting in Phase 1. */
export const TIME_ZONE = "Asia/Dhaka";

/** The interface language, set on <html lang> by the language switch. Dates follow it. */
const isBangla = () => typeof document !== "undefined" && document.documentElement.lang === "bn";
const pick = <T,>(en: T, bn: T) => (isBangla() ? bn : en);

export type TimeFormat = "12h" | "24h";
const timeFmts: Record<TimeFormat, Intl.DateTimeFormat> = {
  "12h": new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, hour: "numeric", minute: "2-digit", hour12: true }),
  "24h": new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
};
let timeFormat: TimeFormat = "12h";

/** The company's choice of 12-hour (9:30 PM) or 24-hour (21:30) times. Set when the session loads. */
export function setTimeFormat(f: TimeFormat | undefined) {
  timeFormat = f === "24h" ? "24h" : "12h";
}
export const getTimeFormat = () => timeFormat;
const dateFmtEn = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, day: "numeric", month: "short", year: "numeric" });
const dateFmtBn = new Intl.DateTimeFormat("bn-BD", { timeZone: TIME_ZONE, day: "numeric", month: "short", year: "numeric" });
const dayKeyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** A moment's time of day in the company's zone: "9:05 PM" or "21:05". */
export const formatTime = (iso: string | null) => (iso ? timeFmts[timeFormat].format(new Date(iso)).replace(/\u202f/g, " ") : "—");

/** A moment's time of day for Excel: a real time value, shown in the company's 12-hour or 24-hour format. */
export function timeCell(iso: string | null): TimeCell | "" {
  if (!iso) return "";
  const parts = timeFmts["24h"].formatToParts(new Date(iso));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { time: (get("hour") * 60 + get("minute")) / 1440, hour12: timeFormat === "12h" };
}

/** A stored "HH:MM" (24-hour, as shifts and settings keep it) in the company's format: "21:05" → "9:05 PM". */
export function formatClock(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm);
  if (!m) return hhmm;
  const h = Number(m[1]);
  if (timeFormat === "24h") return `${String(h).padStart(2, "0")}:${m[2]}`;
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}
export const formatDate = (iso: string | null) => (iso ? pick(dateFmtEn, dateFmtBn).format(new Date(iso)) : "—");

/** YYYY-MM-DD of a moment, in the company's time zone. */
export const dayKey = (date: Date) => dayKeyFmt.format(date);

/** Start and end (exclusive) of a calendar day in the company's time zone, as ISO strings. */
export function dayRange(key: string): { from: string; to: string } {
  // Bangladesh has no daylight saving, so a fixed +06:00 offset is exact.
  const from = new Date(`${key}T00:00:00+06:00`);
  const to = new Date(from.getTime() + 24 * 3600_000);
  return { from: from.toISOString(), to: to.toISOString() };
}

export function timeAgo(iso: string | null, now = Date.now()): string {
  const bn = isBangla();
  if (!iso) return bn ? "কখনও না" : "never";
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 45) return bn ? "এইমাত্র" : "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return bn ? `${minutes} মিনিট আগে` : `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return bn ? `${hours} ঘণ্টা আগে` : `${hours} h ago`;
  return formatDate(iso);
}

const METHODS: Record<string, string> = { FP: "Fingerprint", CD: "Card", PWD: "PIN", FACE: "Face" };

/** "FP+CD" → "Fingerprint + card" */
export function verifyLabel(mode: string | null): string {
  if (!mode) return "Unknown";
  const parts = mode.split("+").map((p) => METHODS[p] ?? p);
  return parts.map((p, i) => (i === 0 ? p : p.toLowerCase())).join(" + ");
}

const STATUS: Record<string, string> = {
  duty_on: "In",
  duty_off: "Out",
  overtime_on: "Overtime in",
  overtime_off: "Overtime out",
  go_out_on: "Went out",
  go_out_off: "Came back",
  in: "In",
  out: "Out",
};

export const attendLabel = (status: string) => STATUS[status] ?? "Punch";

/** Statuses after which a person counts as being on site. */
export const IN_STATUSES = new Set(["duty_on", "overtime_on", "go_out_off", "in"]);

export function deviceName(d: { name: string | null; serial: string }) {
  return d.name?.trim() || d.serial;
}

/* ---------------- Attendance ---------------- */

/** 545 → "9h 05m", 40 → "40m", 0 → "" */
export function formatMinutes(m: number): string {
  if (!m) return "";
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return h ? `${h}h ${String(rest).padStart(2, "0")}m` : `${rest}m`;
}

/** Minutes as decimal hours for spreadsheets: 545 → "9.08" */
export const decimalHours = (m: number) => (m / 60).toFixed(2);

const dayFmts = (locale: string) => ({
  weekday: new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short" }),
  short: new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }),
  long: new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" }),
  month: new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "long", year: "numeric" }),
});
const EN_DAYS = dayFmts("en-GB");
const BN_DAYS = dayFmts("bn-BD");
const days = () => pick(EN_DAYS, BN_DAYS);
const keyDate = (key: string) => new Date(`${key}T00:00:00Z`);

/** "2026-12-01" → "Tue" */
export const weekdayOf = (key: string) => days().weekday.format(keyDate(key));
/** "2026-12-01" → "Tue 1 Dec" */
export const shortDay = (key: string) => days().short.format(keyDate(key)).replace(",", "");
/** "2026-12-01" → "Tuesday 1 December 2026" */
export const longDay = (key: string) => days().long.format(keyDate(key)).replace(",", "");
/** "2026-12" → "December 2026" */
export const monthLabel = (month: string) => days().month.format(keyDate(`${month}-01`));

export function addDaysKey(key: string, n: number): string {
  const d = keyDate(key);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function addMonths(month: string, n: number): string {
  const d = keyDate(`${month}-01`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
}

/** Sunday = 0 … Saturday = 6, as stored in shifts. */
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** The working week in Bangladesh starts on Saturday. */
export const WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5];

export function offDaysLabel(days: number[]): string {
  if (days.length === 0) return "None";
  return WEEK_ORDER.filter((d) => days.includes(d))
    .map((d) => WEEKDAYS[d]!.slice(0, 3))
    .join(", ");
}

/** Shift hours, saying when they end the next day: "10:00 PM – 6:00 AM next day" */
export function shiftHours(s: { startTime: string; endTime: string }, nextDay = "next day"): string {
  const sep = timeFormat === "12h" ? " – " : "–";
  return `${formatClock(s.startTime)}${sep}${formatClock(s.endTime)}${s.endTime <= s.startTime ? ` ${nextDay}` : ""}`;
}

export const DAY_STATUS: Record<string, { label: string; tone: "good" | "warn" | "bad" | "info" | "quiet" }> = {
  present: { label: "Present", tone: "good" },
  late: { label: "Late", tone: "warn" },
  half_day: { label: "Half day", tone: "warn" },
  absent: { label: "Absent", tone: "bad" },
  not_in_yet: { label: "Not in yet", tone: "quiet" },
  upcoming: { label: "Not started", tone: "quiet" },
  off: { label: "Day off", tone: "quiet" },
  holiday: { label: "Holiday", tone: "quiet" },
  worked_off: { label: "Worked a day off", tone: "info" },
  leave: { label: "On leave", tone: "info" },
  not_employed: { label: "Not employed", tone: "quiet" },
};

/** Save rows as a CSV file that Excel opens with Bangla intact. */
export function downloadCsv(filename: string, rows: (string | number)[][]) {
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** 1 → "1 day", 2.5 → "2½ days". */
export function daysLabel(n: number): string {
  const whole = Math.floor(n);
  const half = n - whole >= 0.5;
  const text = `${whole === 0 && half ? "" : whole}${half ? "½" : ""}`;
  return `${text} ${n === 1 ? "day" : "days"}`;
}

/** A number of days without the word: 2.5 → "2½". Two decimals for accruals like 0.17. */
export function dayNumber(n: number): string {
  if (Number.isInteger(n * 2)) {
    const whole = Math.trunc(n);
    const half = Math.abs(n - whole) >= 0.5;
    return `${whole === 0 && half ? (n < 0 ? "-" : "") : whole}${half ? "½" : ""}`;
  }
  return n.toFixed(2);
}

/** "2026-12-01" – "2026-12-03" as "1 Dec – 3 Dec 2026", one day as "1 Dec 2026". */
export function dateSpan(from: string, to: string): string {
  return from === to ? shortDay(from) : `${shortDay(from)} – ${shortDay(to)}`;
}

/** What can be taken: a balance rounded down to a half day (accruals build up in fractions). */
export const takeable = (n: number) => Math.floor(n * 2 + 1e-9) / 2;

const moneyFmt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
/** Taka with lakh grouping: 125000 → "1,25,000". */
export const formatMoney = (n: number) => moneyFmt.format(Math.round(n * 100) / 100);
