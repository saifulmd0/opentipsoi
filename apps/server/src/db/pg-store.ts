import { and, asc, desc, eq, gte, lt, sql, type SQL } from "drizzle-orm";
import type { DeviceUser } from "@opentipsoi/protocol";
import type { Database } from "./index.js";
import { deviceAdminLogs, devices, deviceUsers, employees, punches, punchPhotos } from "./schema.js";
import type {
  AdminLogInput,
  DeviceRecord,
  DeviceSettingsPatch,
  DeviceStore,
  NewDevice,
  PunchInput,
  PunchQuery,
  SavedDeviceUser,
  StoredPunch,
} from "../devices/store.js";

type DeviceRow = typeof devices.$inferSelect;

function toRecord(row: DeviceRow): DeviceRecord {
  return {
    id: row.id,
    serial: row.serial,
    name: row.name,
    status: row.status,
    branchId: row.branchId,
    terminalType: row.terminalType,
    tokenHash: row.tokenHash,
    commPassword: row.commPassword,
    allowSerialAsToken: row.allowSerialAsToken,
    allowedIps: row.allowedIps,
    utcOffsetMinutes: row.utcOffsetMinutes,
    lastSeenAt: row.lastSeenAt,
    lastRemoteAddress: row.lastRemoteAddress,
  };
}

export class PgDeviceStore implements DeviceStore {
  constructor(private readonly db: Database) {}

  async findDevice(serial: string) {
    const [row] = await this.db.select().from(devices).where(eq(devices.serial, serial)).limit(1);
    return row ? toRecord(row) : null;
  }

  async listDevices() {
    const rows = await this.db.select().from(devices).orderBy(devices.id);
    return rows.map(toRecord);
  }

  async createDevice(input: NewDevice) {
    // Two connections from the same serial can race here; the unique serial resolves it.
    const [row] = await this.db
      .insert(devices)
      .values({
        serial: input.serial,
        status: input.status,
        terminalType: input.terminalType,
        lastRemoteAddress: input.remoteAddress,
        lastSeenAt: new Date(),
        utcOffsetMinutes: input.utcOffsetMinutes,
      })
      .onConflictDoNothing({ target: devices.serial })
      .returning();
    if (row) return toRecord(row);
    const existing = await this.findDevice(input.serial);
    if (!existing) throw new Error(`device ${input.serial} vanished during create`);
    return existing;
  }

  async updateDevice(serial: string, patch: DeviceSettingsPatch) {
    if (Object.keys(patch).length === 0) return this.findDevice(serial);
    const [row] = await this.db.update(devices).set(patch).where(eq(devices.serial, serial)).returning();
    return row ? toRecord(row) : null;
  }

  async setTokenHash(deviceId: number, tokenHash: string) {
    await this.db.update(devices).set({ tokenHash }).where(eq(devices.id, deviceId));
  }

  async markSeen(deviceId: number, seen: { at: Date; remoteAddress?: string; deviceTime?: string }) {
    await this.db
      .update(devices)
      .set({
        lastSeenAt: seen.at,
        ...(seen.remoteAddress ? { lastRemoteAddress: seen.remoteAddress } : {}),
        ...(seen.deviceTime ? { lastDeviceTime: seen.deviceTime } : {}),
      })
      .where(eq(devices.id, deviceId));
  }

  async savePunch(punch: PunchInput) {
    return this.db.transaction(async (tx) => {
      const { photo, ...values } = punch;
      const [row] = await tx
        .insert(punches)
        .values({ ...values, hasPhoto: photo !== null })
        .onConflictDoNothing()
        .returning({ id: punches.id });
      if (!row) return { inserted: false, id: null };
      if (photo) await tx.insert(punchPhotos).values({ punchId: row.id, data: photo });
      return { inserted: true, id: row.id };
    });
  }

  async saveAdminLog(log: AdminLogInput) {
    const rows = await this.db.insert(deviceAdminLogs).values(log).onConflictDoNothing().returning({ id: deviceAdminLogs.id });
    return { inserted: rows.length > 0 };
  }

  async listPunches(query: PunchQuery): Promise<StoredPunch[]> {
    const where: SQL[] = [];
    if (query.deviceId !== undefined) where.push(eq(punches.deviceId, query.deviceId));
    if (query.deviceUserId !== undefined) where.push(eq(punches.deviceUserId, query.deviceUserId));
    if (query.from) where.push(gte(punches.punchedAt, query.from));
    if (query.to) where.push(lt(punches.punchedAt, query.to));
    const rows = await this.db
      .select({
        punch: punches,
        deviceName: deviceUsers.name,
        employeeId: employees.id,
        nameEn: employees.nameEn,
        nameBn: employees.nameBn,
      })
      .from(punches)
      .leftJoin(deviceUsers, and(eq(deviceUsers.deviceId, punches.deviceId), eq(deviceUsers.userId, punches.deviceUserId)))
      .leftJoin(employees, eq(employees.deviceUserId, punches.deviceUserId))
      .where(and(...where))
      .orderBy(desc(punches.punchedAt), desc(punches.id))
      .limit(query.limit);
    return rows.map(({ punch, deviceName, employeeId, nameEn, nameBn }) => ({
      ...punch,
      attendStatus: punch.attendStatus ?? "unknown",
      userName: nameEn ?? deviceName,
      userNameBn: nameBn,
      employeeId,
    }));
  }

  private userValues(deviceId: number, user: DeviceUser) {
    return {
      deviceId,
      userId: user.userId,
      name: user.name,
      privilege: String(user.privilege),
      enabled: user.enabled,
      card: user.card,
      hasPassword: user.hasPassword,
      fingers: user.fingers,
      faceEnrolled: user.faceEnrolled,
      syncedAt: new Date(),
    };
  }

  async replaceDeviceUsers(deviceId: number, users: DeviceUser[]) {
    await this.db.transaction(async (tx) => {
      await tx.delete(deviceUsers).where(eq(deviceUsers.deviceId, deviceId));
      if (users.length > 0) await tx.insert(deviceUsers).values(users.map((u) => this.userValues(deviceId, u)));
    });
  }

  async upsertDeviceUser(deviceId: number, user: DeviceUser) {
    const values = this.userValues(deviceId, user);
    const { deviceId: _d, userId: _u, ...update } = values;
    await this.db.insert(deviceUsers).values(values).onConflictDoUpdate({
      target: [deviceUsers.deviceId, deviceUsers.userId],
      set: update,
    });
  }

  async removeDeviceUser(deviceId: number, userId: string) {
    await this.db.delete(deviceUsers).where(and(eq(deviceUsers.deviceId, deviceId), eq(deviceUsers.userId, userId)));
  }

  async listDeviceUsers(deviceId: number): Promise<SavedDeviceUser[]> {
    const rows = await this.db
      .select()
      .from(deviceUsers)
      .where(eq(deviceUsers.deviceId, deviceId))
      .orderBy(sql`length(${deviceUsers.userId})`, asc(deviceUsers.userId));
    return rows.map((r) => ({
      userId: r.userId,
      name: r.name,
      privilege: r.privilege,
      department: "",
      enabled: r.enabled,
      timeSets: [],
      card: r.card,
      hasPassword: r.hasPassword,
      fingers: r.fingers,
      faceEnrolled: r.faceEnrolled,
      syncedAt: r.syncedAt,
    }));
  }

  async findUserName(deviceId: number, userId: string) {
    const [emp] = await this.db.select({ name: employees.nameEn }).from(employees).where(eq(employees.deviceUserId, userId)).limit(1);
    if (emp) return emp.name;
    const [row] = await this.db
      .select({ name: deviceUsers.name })
      .from(deviceUsers)
      .where(and(eq(deviceUsers.deviceId, deviceId), eq(deviceUsers.userId, userId)))
      .limit(1);
    return row?.name ?? null;
  }
}
