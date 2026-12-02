import { normalizeAttendStatus, parseDeviceTime, type XmlFields } from "@opentipsoi/protocol";
import type { PunchInput } from "./store.js";

export function toInt(value: string | undefined): number | null {
  if (value === undefined || !/^-?\d+$/.test(value.trim())) return null;
  return Number(value.trim());
}

/**
 * A punch from a device message: a live TimeLog/TimeLog_v2, or a log read back
 * with GetFirstGlog/GetNextGlog (same fields). Live and read-back copies of one
 * log give the same LogID and Time, so the database stores it once.
 */
export function punchFromFields(deviceId: number, f: XmlFields, clock: { utcOffsetMinutes: number }): PunchInput {
  const rawTime = f.Time ?? "";
  const photo = f.LogImage ? Buffer.from(f.LogImage, "base64") : null;
  return {
    deviceId,
    deviceLogId: toInt(f.LogID),
    deviceUserId: (f.UserID ?? "").trim(),
    punchedAt: parseDeviceTime(rawTime, clock),
    rawTime,
    verifyMode: f.Action || null,
    attendStatus: normalizeAttendStatus(f.AttendStat),
    rawAttendStatus: f.AttendStat || null,
    apStat: f.APStat || null,
    jobCode: toInt(f.JobCode),
    photo: photo && photo.length > 0 ? photo : null,
  };
}
