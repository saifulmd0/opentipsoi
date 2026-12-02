import { decodeCardNumber, decodeFingerMask, decodeUserName, encodeCardNumber, encodeUserName } from "./codecs.js";
import { yesNo, type OutgoingFields, type XmlFields } from "./xml.js";

export const PRIVILEGES = ["User", "Manager", "Administrator"] as const;
export type Privilege = (typeof PRIVILEGES)[number];

/**
 * AttendStat values. The spec spells them with spaces ("Duty On"), but Tipsoi's own
 * demo log from a real P205 shows "DutyOff", so compare after stripping spaces.
 */
export const ATTEND_STATUSES = {
  DutyOn: "duty_on",
  DutyOff: "duty_off",
  OvertimeOn: "overtime_on",
  OvertimeOff: "overtime_off",
  GoOutOn: "go_out_on",
  GoOutOff: "go_out_off",
  In: "in",
  Out: "out",
} as const;
export type AttendStatus = (typeof ATTEND_STATUSES)[keyof typeof ATTEND_STATUSES] | "unknown";

export function normalizeAttendStatus(value: string | undefined): AttendStatus {
  const key = (value ?? "").replace(/\s+/g, "");
  const match = Object.entries(ATTEND_STATUSES).find(([k]) => k.toLowerCase() === key.toLowerCase());
  return match ? match[1] : "unknown";
}

/** Verification method / event reported in TimeLog <Action>. Kept as the device's own string. */
export const VERIFY_ACTIONS = [
  "Tamper", "FP", "PWD", "CD", "HandLock", "ProgLock", "ProgOpen", "ProgClose", "AutoRecover",
  "LockOver", "IlgOpen", "FP+CD", "FP+PWD", "CD+PWD", "FP+CD+PWD", "Duress", "InvalidTZ", "VerifyFail",
] as const;

/** Device user id range from the spec. Kept as a string so leading zeros never get lost. */
export function isValidUserId(id: string): boolean {
  return /^\d{1,8}$/.test(id) && Number(id) >= 1;
}

export interface DeviceUser {
  userId: string;
  name: string;
  privilege: Privilege | string;
  department: string;
  enabled: boolean;
  timeSets: number[];
  card: string | null;
  hasPassword: boolean;
  fingers: number[];
  faceEnrolled: boolean;
}

/** Parse the body shared by GetUserData / GetFirstUserData / GetNextUserData replies. */
export function parseDeviceUser(fields: XmlFields): DeviceUser {
  const timeSets: number[] = [];
  for (let i = 1; i <= 5; i++) {
    const v = fields[`TimeSet${i}`];
    if (v !== undefined && v !== "") timeSets.push(Number(v));
  }
  return {
    userId: fields.UserID ?? "",
    name: decodeUserName(fields.Name),
    privilege: fields.Privilege ?? "User",
    department: fields.Depart ?? "",
    enabled: fields.Enabled === undefined ? true : yesNo(fields.Enabled),
    timeSets,
    card: decodeCardNumber(fields.Card),
    // The PIN itself is never kept; we only record that one exists.
    hasPassword: (fields.PWD ?? "") !== "",
    fingers: decodeFingerMask(fields.Fingers),
    faceEnrolled: yesNo(fields.FaceEnrolled),
  };
}

export interface SetUserInput {
  userId: string;
  name?: string;
  privilege?: Privilege;
  enabled?: boolean;
  /** Decimal card number; null removes the card. */
  card?: string | null;
  /** PIN; null removes it. */
  password?: string | null;
  allowNoCertificate?: boolean;
}

export function buildSetUserFields(input: SetUserInput): OutgoingFields {
  if (!isValidUserId(input.userId)) throw new RangeError(`invalid device user id: ${input.userId}`);
  return {
    UserID: input.userId,
    Type: "Set",
    Name: input.name === undefined ? undefined : encodeUserName(input.name),
    Privilege: input.privilege,
    Enabled: input.enabled,
    Card: input.card === undefined ? undefined : input.card === null ? null : encodeCardNumber(input.card),
    PWD: input.password,
    AllowNoCertificate: input.allowNoCertificate,
  };
}
