import {
  buildSetUserFields,
  isValidUserId,
  parseDeviceUser,
  yesNo,
  type DeviceUser,
  type SetUserInput,
  type XmlFields,
} from "@opentipsoi/protocol";
import { CommandError, type DeviceSession } from "./session.js";

/** Tag names that are protocol envelope, not data, in device replies. */
const ENVELOPE = new Set(["TerminalType", "TerminalID", "DeviceSerialNo", "Response", "Result"]);

function payload(reply: XmlFields): Record<string, string> {
  return Object.fromEntries(Object.entries(reply).filter(([k]) => !ENVELOPE.has(k)));
}

/**
 * Download every user from the device. There is no "get all" command:
 * GetFirstUserData, then "next after <id>" until More=No.
 *
 * GetNextUserDataExt names the previous user, so a lost reply can be retried
 * without skipping anyone. A real P205 ignores commands while someone is in its
 * menu (seen 2026-12-01), hence the retries. The P205 holds at most 1,500 users;
 * the cap stops a buggy firmware loop from running forever.
 */
export async function getAllUsers(session: DeviceSession, maxUsers = 5_000): Promise<DeviceUser[]> {
  const users: DeviceUser[] = [];
  let reply: XmlFields;
  try {
    reply = await withRetry(() => session.request("GetFirstUserData"));
  } catch (err) {
    // An empty device answers Fail to GetFirstUserData.
    if (err instanceof CommandError && err.code === "device_failed") return users;
    throw err;
  }
  for (;;) {
    if (reply.UserID) users.push(parseDeviceUser(reply));
    if (!yesNo(reply.More)) return users;
    if (users.length >= maxUsers) throw new Error(`device reported more than ${maxUsers} users; stopping`);
    const lastId = users[users.length - 1]?.userId;
    reply = await withRetry(() =>
      lastId ? session.request("GetNextUserDataExt", { UserID: lastId }) : session.request("GetNextUserData"),
    );
  }
}

/** Retry a read-only command that timed out (device busy), up to `attempts` times. */
async function withRetry<T>(run: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await run();
    } catch (err) {
      if (!(err instanceof CommandError && err.code === "timeout") || i >= attempts) throw err;
    }
  }
}

export async function getUser(session: DeviceSession, userId: string): Promise<DeviceUser | null> {
  if (!isValidUserId(userId)) throw new RangeError(`invalid device user id: ${userId}`);
  try {
    return parseDeviceUser(await session.request("GetUserData", { UserID: userId }));
  } catch (err) {
    if (err instanceof CommandError && err.code === "device_failed") return null;
    throw err;
  }
}

export async function setUser(session: DeviceSession, input: SetUserInput): Promise<void> {
  await session.request("SetUserData", buildSetUserFields(input));
}

export async function deleteUser(session: DeviceSession, userId: string): Promise<void> {
  if (!isValidUserId(userId)) throw new RangeError(`invalid device user id: ${userId}`);
  await session.request("SetUserData", { UserID: userId, Type: "Delete" });
}

export async function getDeviceStatus(session: DeviceSession): Promise<Record<string, string>> {
  return payload(await session.request("GetDeviceStatusAll"));
}

export async function getDeviceInfo(session: DeviceSession): Promise<Record<string, string>> {
  return payload(await session.request("GetDeviceInfoAll"));
}

export type EnrollKind = "face" | "finger" | "card";

const ENROLL_BACKUP: Record<EnrollKind, string> = {
  face: "RemoteEnrollFace",
  finger: "RemoteEnrollFP",
  card: "RemoteEnrollCard",
};

/**
 * Put the device into enrollment mode so the person can scan at the terminal.
 * The spec's request has no UserID; Tipsoi's simulator sends one. We send it,
 * and the live test session will show whether the P205 uses it.
 */
export async function startRemoteEnroll(
  session: DeviceSession,
  input: { userId: string; kind: EnrollKind; fingerNo?: number },
): Promise<string> {
  if (!isValidUserId(input.userId)) throw new RangeError(`invalid device user id: ${input.userId}`);
  if (input.fingerNo !== undefined && !(Number.isInteger(input.fingerNo) && input.fingerNo >= 0 && input.fingerNo <= 9)) {
    throw new RangeError("fingerNo must be 0-9");
  }
  const reply = await session.request(
    "RemoteEnroll",
    { UserID: input.userId, Backup: ENROLL_BACKUP[input.kind], FingerNo: input.fingerNo },
    60_000,
  );
  return reply.ResultCode ?? "Unknown";
}

export async function cancelRemoteEnroll(session: DeviceSession): Promise<string> {
  const reply = await session.request("ExitRemoteEnroll");
  return reply.ResultCode ?? "Unknown";
}

/* ------------------------------------------------------------------ */
/* Log history (GetGlogPosInfo, GetFirstGlog, GetNextGlog)              */
/* ------------------------------------------------------------------ */

/**
 * How many attendance logs the device holds. Tipsoi's PDF lists GetFirstGlog and
 * GetNextGlog without their fields; the formats come from the same protocol family
 * (M50 / AMT terminals) and were confirmed on a P205 on 2026-12-02:
 *   GetGlogPosInfo → <LogCount>1524</LogCount><StartPos>0</StartPos><MaxCount>150000</MaxCount> (no Result)
 *   GetFirstGlog <BeginLogPos>0</BeginLogPos> [<StartTime>2026-11-01-T00:00:00Z</StartTime><EndTime>…</EndTime>]
 *   GetNextGlog <BeginLogPos>n</BeginLogPos>
 *   → one log like a TimeLog_v2 (LogID, Time, UserID, Action, AttendStat…), or <Result>Fail</Result> at the end.
 * About 0.3 s per log.
 */
export async function getLogPosition(session: DeviceSession): Promise<{ logCount: number | null; maxCount: number | null; raw: Record<string, string> }> {
  const reply = await withRetry(() => session.request("GetGlogPosInfo", {}, 15_000, { allowFail: true }));
  const n = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v.trim()) ? Number(v.trim()) : null);
  return { logCount: n(reply.LogCount), maxCount: n(reply.MaxCount), raw: payload(reply) };
}

/**
 * One stored attendance log at or after position `beginLogPos`, or null at the end
 * of the log. The device keeps a cursor: GetFirstGlog starts it (optionally limited
 * to a time range), GetNextGlog continues from the position given. A Fail reply,
 * or a reply without a LogID, means there is nothing more.
 */
export async function readLog(
  session: DeviceSession,
  input: { first: boolean; beginLogPos: number; startTime?: string; endTime?: string },
): Promise<XmlFields | null> {
  const fields: Record<string, string | number> = { BeginLogPos: input.beginLogPos };
  if (input.first && input.startTime) fields.StartTime = input.startTime;
  if (input.first && input.endTime) fields.EndTime = input.endTime;
  const reply = await withRetry(() => session.request(input.first ? "GetFirstGlog" : "GetNextGlog", fields, 15_000, { allowFail: true }));
  const ok = reply.Result === undefined || /^(ok|0|success|succeeded)$/i.test(reply.Result.trim());
  // The P205's very first log has LogID 0, so 0 is a real entry (seen 2026-12-02).
  const hasId = reply.LogID !== undefined && /^\d+$/.test(reply.LogID.trim());
  if (!ok || !hasId || !reply.UserID?.trim()) return null;
  return reply;
}

/* ------------------------------------------------------------------ */
/* Biometric templates, to copy a person to another device              */
/* ------------------------------------------------------------------ */

/** A fingerprint template (base64), or null when that finger is not enrolled. */
export async function getFingerTemplate(session: DeviceSession, userId: string, fingerNo: number): Promise<string | null> {
  const reply = await withRetry(() => session.request("GetFingerData", { UserID: userId, FingerNo: fingerNo }, 15_000, { allowFail: true }));
  const data = reply.FingerData?.trim();
  return data ? data : null;
}

export async function setFingerTemplate(session: DeviceSession, userId: string, fingerNo: number, data: string, privilege = "User"): Promise<void> {
  await session.request("SetFingerData", { UserID: userId, Privilege: privilege, FingerNo: fingerNo, DuplicationCheck: 1, Duress: 0, FingerData: data }, 20_000);
}

/** The face template (base64), or null when no face is enrolled. */
export async function getFaceTemplate(session: DeviceSession, userId: string): Promise<string | null> {
  const reply = await withRetry(() => session.request("GetFaceData", { UserID: userId }, 20_000, { allowFail: true }));
  const data = reply.FaceData?.trim();
  return data ? data : null;
}

export async function setFaceTemplate(session: DeviceSession, userId: string, data: string, privilege = "User"): Promise<void> {
  await session.request("SetFaceData", { UserID: userId, Privilege: privilege, DuplicationCheck: "Yes", FaceData: data }, 30_000);
}
