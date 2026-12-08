/**
 * Calendar helpers. A "day key" is a YYYY-MM-DD date in the company's time zone.
 * Day keys are handled as plain calendar dates (UTC arithmetic), and only turned
 * into real moments with `zonedTime`.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(timeZone: string) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

function wallClock(at: Date, timeZone: string) {
  const parts = partsFormatter(timeZone).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

/** A time of day for people to read: "9:05 PM" (12h) or "21:05" (24h), in the zone. */
export function clockText(at: Date, timeZone: string, format: "12h" | "24h" = "12h"): string {
  const { hour, minute } = wallClock(at, timeZone);
  return hourMinuteText(hour, minute, format);
}

/** "21:05" (a stored shift or setting time) → "9:05 PM", or unchanged for 24h. */
export function clockOf(hhmm: string, format: "12h" | "24h" = "12h"): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return m ? hourMinuteText(Number(m[1]), Number(m[2]), format) : hhmm;
}

function hourMinuteText(hour: number, minute: number, format: "12h" | "24h"): string {
  const mm = String(minute).padStart(2, "0");
  if (format === "24h") return `${String(hour).padStart(2, "0")}:${mm}`;
  return `${hour % 12 || 12}:${mm} ${hour < 12 ? "AM" : "PM"}`;
}

/** Minutes the zone is ahead of UTC at that moment (360 for Asia/Dhaka). */
export function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const w = wallClock(at, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** The moment that is `minuteOfDay` minutes after midnight of `day` in the zone. Minutes may exceed a day or be negative. */
export function zonedTime(day: string, minuteOfDay: number, timeZone: string): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d, 0, minuteOfDay);
  const first = zoneOffsetMinutes(new Date(wall), timeZone);
  let t = wall - first * 60_000;
  const second = zoneOffsetMinutes(new Date(t), timeZone);
  if (second !== first) t = wall - second * 60_000;
  return new Date(t);
}

/** The day key of a moment, in the zone. */
export function dayKeyOf(at: Date, timeZone: string): string {
  const w = wallClock(at, timeZone);
  return `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")}`;
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(day: string): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Every day key from `from` to `to`, both included. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) out.push(day);
  return out;
}

/** First and last day of a "YYYY-MM" month. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

/** "09:30" → 570 */
export function parseClock(hhmm: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!match) throw new Error(`not a time: ${hhmm}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

export const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
export const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
