import type { DeviceUser } from "@opentipsoi/protocol";

export type DeviceStatus = "pending" | "approved" | "blocked";

export interface DeviceRecord {
  id: number;
  serial: string;
  name: string | null;
  status: DeviceStatus;
  branchId: number | null;
  terminalType: string | null;
  tokenHash: string | null;
  commPassword: string | null;
  allowSerialAsToken: boolean;
  allowedIps: string | null;
  utcOffsetMinutes: number;
  lastSeenAt: Date | null;
  lastRemoteAddress: string | null;
}

export interface NewDevice {
  serial: string;
  status: DeviceStatus;
  terminalType: string | null;
  remoteAddress: string;
  utcOffsetMinutes: number;
}

export interface PunchInput {
  deviceId: number;
  deviceLogId: number | null;
  deviceUserId: string;
  punchedAt: Date | null;
  rawTime: string;
  verifyMode: string | null;
  attendStatus: string;
  rawAttendStatus: string | null;
  apStat: string | null;
  jobCode: number | null;
  photo: Buffer | null;
}

export interface AdminLogInput {
  deviceId: number;
  deviceLogId: number | null;
  adminUserId: string | null;
  targetUserId: string | null;
  action: string;
  stat: number | null;
  loggedAt: Date | null;
  rawTime: string;
}

export interface StoredPunch extends Omit<PunchInput, "photo"> {
  id: number;
  hasPhoto: boolean;
  receivedAt: Date;
  /** The employee's name, or the name stored on the device for people who are not employees. */
  userName: string | null;
  /** Bangla name of the employee, when recorded. */
  userNameBn?: string | null;
  employeeId?: number | null;
}

export interface SavedDeviceUser extends DeviceUser {
  syncedAt: Date;
}

export interface PunchQuery {
  deviceId?: number;
  deviceUserId?: string;
  from?: Date;
  to?: Date;
  limit: number;
}

export type DeviceSettingsPatch = Partial<
  Pick<DeviceRecord, "name" | "status" | "branchId" | "commPassword" | "allowSerialAsToken" | "allowedIps" | "utcOffsetMinutes">
>;

/** Persistence used by the device gateway. Postgres in production, in-memory in tests. */
export interface DeviceStore {
  findDevice(serial: string): Promise<DeviceRecord | null>;
  listDevices(): Promise<DeviceRecord[]>;
  createDevice(input: NewDevice): Promise<DeviceRecord>;
  updateDevice(serial: string, patch: DeviceSettingsPatch): Promise<DeviceRecord | null>;
  setTokenHash(deviceId: number, tokenHash: string): Promise<void>;
  markSeen(deviceId: number, seen: { at: Date; remoteAddress?: string; deviceTime?: string }): Promise<void>;
  /** Returns false when the punch was already stored (device resend). */
  savePunch(punch: PunchInput): Promise<{ inserted: boolean; id: number | null }>;
  saveAdminLog(log: AdminLogInput): Promise<{ inserted: boolean }>;
  listPunches(query: PunchQuery): Promise<StoredPunch[]>;
  /** Replace our copy of a device's users with a fresh download. */
  replaceDeviceUsers(deviceId: number, users: DeviceUser[]): Promise<void>;
  upsertDeviceUser(deviceId: number, user: DeviceUser): Promise<void>;
  removeDeviceUser(deviceId: number, userId: string): Promise<void>;
  listDeviceUsers(deviceId: number): Promise<SavedDeviceUser[]>;
  findUserName(deviceId: number, userId: string): Promise<string | null>;
}

export class MemoryDeviceStore implements DeviceStore {
  devices: DeviceRecord[] = [];
  punches: StoredPunch[] = [];
  adminLogs: AdminLogInput[] = [];
  deviceUsers = new Map<number, Map<string, SavedDeviceUser>>();
  private nextId = 1;

  async findDevice(serial: string) {
    return this.devices.find((d) => d.serial === serial) ?? null;
  }

  async listDevices() {
    return [...this.devices];
  }

  async createDevice(input: NewDevice) {
    const record: DeviceRecord = {
      id: this.nextId++,
      serial: input.serial,
      name: null,
      status: input.status,
      branchId: null,
      terminalType: input.terminalType,
      tokenHash: null,
      commPassword: null,
      allowSerialAsToken: false,
      allowedIps: null,
      utcOffsetMinutes: input.utcOffsetMinutes,
      lastSeenAt: new Date(),
      lastRemoteAddress: input.remoteAddress,
    };
    this.devices.push(record);
    return record;
  }

  async updateDevice(serial: string, patch: DeviceSettingsPatch) {
    const device = await this.findDevice(serial);
    if (!device) return null;
    Object.assign(device, patch);
    return device;
  }

  async setTokenHash(deviceId: number, tokenHash: string) {
    const device = this.devices.find((d) => d.id === deviceId);
    if (device) device.tokenHash = tokenHash;
  }

  async markSeen(deviceId: number, seen: { at: Date; remoteAddress?: string }) {
    const device = this.devices.find((d) => d.id === deviceId);
    if (!device) return;
    device.lastSeenAt = seen.at;
    if (seen.remoteAddress) device.lastRemoteAddress = seen.remoteAddress;
  }

  async savePunch(punch: PunchInput) {
    const duplicate = this.punches.some(
      (p) => p.deviceId === punch.deviceId && p.deviceLogId === punch.deviceLogId && p.rawTime === punch.rawTime,
    );
    if (duplicate) return { inserted: false, id: null };
    const { photo, ...rest } = punch;
    const stored: StoredPunch = {
      ...rest,
      id: this.punches.length + 1,
      hasPhoto: photo !== null,
      receivedAt: new Date(),
      userName: null,
    };
    this.punches.push(stored);
    return { inserted: true, id: stored.id };
  }

  async saveAdminLog(log: AdminLogInput) {
    const duplicate = this.adminLogs.some(
      (l) => l.deviceId === log.deviceId && l.deviceLogId === log.deviceLogId && l.rawTime === log.rawTime,
    );
    if (duplicate) return { inserted: false };
    this.adminLogs.push(log);
    return { inserted: true };
  }

  async listPunches(query: PunchQuery) {
    return this.punches
      .filter(
        (p) =>
          (query.deviceId === undefined || p.deviceId === query.deviceId) &&
          (query.deviceUserId === undefined || p.deviceUserId === query.deviceUserId) &&
          (query.from === undefined || (p.punchedAt !== null && p.punchedAt >= query.from)) &&
          (query.to === undefined || (p.punchedAt !== null && p.punchedAt < query.to)),
      )
      .slice(-query.limit)
      .reverse()
      .map((p) => ({ ...p, userName: this.deviceUsers.get(p.deviceId)?.get(p.deviceUserId)?.name ?? null }));
  }

  async replaceDeviceUsers(deviceId: number, users: DeviceUser[]) {
    const now = new Date();
    this.deviceUsers.set(deviceId, new Map(users.map((u) => [u.userId, { ...u, syncedAt: now }])));
  }

  async upsertDeviceUser(deviceId: number, user: DeviceUser) {
    const users = this.deviceUsers.get(deviceId) ?? new Map<string, SavedDeviceUser>();
    users.set(user.userId, { ...user, syncedAt: new Date() });
    this.deviceUsers.set(deviceId, users);
  }

  async removeDeviceUser(deviceId: number, userId: string) {
    this.deviceUsers.get(deviceId)?.delete(userId);
  }

  async listDeviceUsers(deviceId: number) {
    return [...(this.deviceUsers.get(deviceId)?.values() ?? [])].sort((a, b) => Number(a.userId) - Number(b.userId));
  }

  async findUserName(deviceId: number, userId: string) {
    return this.deviceUsers.get(deviceId)?.get(userId)?.name ?? null;
  }
}
