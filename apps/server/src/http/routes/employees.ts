import { and, asc, eq, ilike, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isValidUserId } from "@opentipsoi/protocol";
import type { Database } from "../../db/index.js";
import { branches, departments, designations, devices, deviceUsers, employeePhotos, employees, EMPLOYEE_STATUSES, GENDERS, PAYMENT_METHODS, users } from "../../db/schema.js";
import { getFaceTemplate, getFingerTemplate, getUser, setFaceTemplate, setFingerTemplate, setUser } from "../../devices/commands.js";
import type { DeviceGateway } from "../../devices/gateway.js";
import { CommandError } from "../../devices/session.js";
import { refreshDeviceUser } from "../../devices/sync.js";
import { audit, currentUser, EVERYONE, HttpError, notFound, requireRole, type AppContext } from "../context.js";

const HR_ROLES = EVERYONE; // owner, admin and HR all manage employees

const idParams = z.object({ id: z.coerce.number().int().positive() });
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();
const optionalId = z.number().int().positive().nullable().optional();
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.")
  .nullable()
  .optional();

export const employeeFields = {
  code: z.string().trim().min(1, "Enter an employee number.").max(40),
  deviceUserId: z
    .string()
    .trim()
    .refine((v) => v === "" || isValidUserId(v), "Device ID must be a number from 1 to 99999999.")
    .transform((v) => (v === "" ? null : v.replace(/^0+/, "")))
    .nullable()
    .optional(),
  nameEn: z.string().trim().min(1, "Enter the name in English.").max(100),
  nameBn: optionalText(100),
  phone: optionalText(30),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .refine((v) => v === "" || z.string().email().safeParse(v).success, "Enter a valid email address.")
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional(),
  branchId: optionalId,
  departmentId: optionalId,
  designationId: optionalId,
  joinedOn: isoDate,
  status: z.enum(EMPLOYEE_STATUSES).optional(),
  leftOn: isoDate,
  notes: optionalText(2000),
  gender: z.enum(GENDERS).nullable().optional(),
  dateOfBirth: isoDate,
  confirmedOn: isoDate,
  managerId: optionalId,
  nationalId: optionalText(40),
  presentAddress: optionalText(500),
  permanentAddress: optionalText(500),
  emergencyName: optionalText(100),
  emergencyRelation: optionalText(50),
  emergencyPhone: optionalText(30),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
  bankName: optionalText(100),
  bankBranch: optionalText(100),
  bankAccountName: optionalText(100),
  bankAccountNo: optionalText(40),
  bankRoutingNo: optionalText(20),
  walletProvider: optionalText(30),
  walletNumber: optionalText(20),
};

/** Profile details shown on one employee's page (not in lists). */
const profileColumns = {
  gender: employees.gender,
  dateOfBirth: employees.dateOfBirth,
  confirmedOn: employees.confirmedOn,
  managerId: employees.managerId,
  nationalId: employees.nationalId,
  presentAddress: employees.presentAddress,
  permanentAddress: employees.permanentAddress,
  emergencyName: employees.emergencyName,
  emergencyRelation: employees.emergencyRelation,
  emergencyPhone: employees.emergencyPhone,
  paymentMethod: employees.paymentMethod,
  bankName: employees.bankName,
  bankBranch: employees.bankBranch,
  bankAccountName: employees.bankAccountName,
  bankAccountNo: employees.bankAccountNo,
  bankRoutingNo: employees.bankRoutingNo,
  walletProvider: employees.walletProvider,
  walletNumber: employees.walletNumber,
};
export const createBody = z.object(employeeFields).strict();
export const patchBody = z.object(employeeFields).partial().strict();

const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum([...EMPLOYEE_STATUSES, "all"]).default("active"),
  branchId: z.coerce.number().int().positive().optional(),
  departmentId: z.coerce.number().int().positive().optional(),
});

/** One row of a bulk upload: employee fields, with branch, department and designation by name. */
const bulkRow = z
  .object({
    ...Object.fromEntries(Object.keys(employeeFields).map((k) => [k, z.any().optional()])),
    code: z.string().optional(),
    branch: z.string().max(100).optional(),
    department: z.string().max(100).optional(),
    designation: z.string().max(100).optional(),
  })
  .strict();
const bulkBody = z.object({ rows: z.array(bulkRow).min(1).max(5000), dryRun: z.boolean().optional() }).strict();

const pushBody = z.object({ serials: z.array(z.string().min(1).max(64)).max(50).optional() }).strict();
const importBody = z.object({ serial: z.string().min(1).max(64) }).strict();

/** A line manager must exist, not be the person, and not make a loop (A → B → A). */
export async function checkManager(db: Database, id: number | null, managerId: number | null | undefined) {
  if (!managerId) return;
  if (managerId === id) throw new HttpError(400, "Someone cannot be their own line manager.");
  let next: number | null = managerId;
  for (let i = 0; next && i < 50; i++) {
    if (next === id) throw new HttpError(400, "That would make a loop of line managers.");
    const [m] = await db.select({ managerId: employees.managerId }).from(employees).where(eq(employees.id, next));
    if (!m && next === managerId) throw new HttpError(400, "The line manager does not exist.");
    next = m?.managerId ?? null;
  }
}

/** Devices show at most 24 characters and no Bangla, so they get a trimmed English name. */
export const deviceName = (nameEn: string) => nameEn.normalize("NFKC").replace(/[^\x20-\x7E]/g, "").trim().slice(0, 24) || "Employee";

/** Enrollment summary per device user id, across all devices. */
async function enrollmentByDeviceUserId(db: Database, ids: string[]) {
  if (ids.length === 0) return new Map<string, { devices: number; fingers: number; face: boolean; card: boolean }>();
  const rows = await db
    .select({
      userId: deviceUsers.userId,
      devices: sql<number>`count(*)::int`,
      fingers: sql<number>`max(coalesce(array_length(${deviceUsers.fingers}, 1), 0))::int`,
      face: sql<boolean>`bool_or(${deviceUsers.faceEnrolled})`,
      card: sql<boolean>`bool_or(${deviceUsers.card} is not null)`,
    })
    .from(deviceUsers)
    .where(inArray(deviceUsers.userId, ids))
    .groupBy(deviceUsers.userId);
  return new Map(rows.map((r) => [r.userId, r]));
}

const listColumns = {
  id: employees.id,
  code: employees.code,
  deviceUserId: employees.deviceUserId,
  nameEn: employees.nameEn,
  nameBn: employees.nameBn,
  phone: employees.phone,
  email: employees.email,
  branchId: employees.branchId,
  departmentId: employees.departmentId,
  designationId: employees.designationId,
  joinedOn: employees.joinedOn,
  status: employees.status,
  leftOn: employees.leftOn,
  notes: employees.notes,
  branch: branches.name,
  department: departments.name,
  designation: designations.name,
};

function selectEmployees(db: Database) {
  return db
    .select(listColumns)
    .from(employees)
    .leftJoin(branches, eq(branches.id, employees.branchId))
    .leftJoin(departments, eq(departments.id, employees.departmentId))
    .leftJoin(designations, eq(designations.id, employees.designationId));
}

/** Put one employee on one device (create or rename), then re-read what the device holds. */
async function pushToDevice(gateway: DeviceGateway, ctx: AppContext, serial: string, emp: { deviceUserId: string; nameEn: string }) {
  const session = gateway.getSession(serial);
  if (!session) return { serial, ok: false, error: "Device is offline." };
  try {
    await setUser(session, { userId: emp.deviceUserId, name: deviceName(emp.nameEn), allowNoCertificate: true });
    await refreshDeviceUser(session, ctx.store, emp.deviceUserId);
    ctx.live.publish({ type: "users", serial });
    return { serial, ok: true };
  } catch (err) {
    const busy = err instanceof CommandError && err.code === "timeout";
    return { serial, ok: false, error: busy ? "Device did not answer (menu open?)." : (err as Error).message };
  }
}

export function registerEmployees(app: FastifyInstance, ctx: AppContext) {
  const { db, gateway } = ctx;
  const guard = { preHandler: requireRole(HR_ROLES) };

  app.get("/api/employees", guard, async (req) => {
    const q = listQuery.parse(req.query);
    const where: SQL[] = [];
    if (q.status !== "all") where.push(eq(employees.status, q.status));
    if (q.branchId) where.push(eq(employees.branchId, q.branchId));
    if (q.departmentId) where.push(eq(employees.departmentId, q.departmentId));
    if (q.search) {
      const like = `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(
        or(ilike(employees.nameEn, like), ilike(employees.nameBn, like), ilike(employees.code, like), eq(employees.deviceUserId, q.search), ilike(employees.phone, like))!,
      );
    }
    const rows = await selectEmployees(db).where(and(...where)).orderBy(asc(employees.nameEn));
    const enrolled = await enrollmentByDeviceUserId(db, rows.flatMap((r) => (r.deviceUserId ? [r.deviceUserId] : [])));
    return rows.map((r) => ({ ...r, enrollment: (r.deviceUserId && enrolled.get(r.deviceUserId)) || null }));
  });

  /** One employee, and where they are on devices. */
  app.get("/api/employees/:id", guard, async (req) => {
    const { id } = idParams.parse(req.params);
    const [emp] = await selectEmployees(db).where(eq(employees.id, id)).limit(1);
    if (!emp) throw notFound("Employee");
    const allDevices = await db.select().from(devices).where(eq(devices.status, "approved")).orderBy(asc(devices.name));
    const present = emp.deviceUserId
      ? await db.select().from(deviceUsers).where(eq(deviceUsers.userId, emp.deviceUserId))
      : [];
    const online = new Set(gateway.onlineSerials());
    const onDevices = allDevices
      .map((d) => {
        const du = present.find((p) => p.deviceId === d.id);
        const expected = emp.status === "active" && emp.branchId !== null && d.branchId === emp.branchId;
        return {
          serial: d.serial,
          name: d.name,
          online: online.has(d.serial),
          expected,
          onDevice: Boolean(du),
          nameOnDevice: du?.name ?? null,
          fingers: du?.fingers.length ?? 0,
          face: du?.faceEnrolled ?? false,
          card: du?.card ?? null,
        };
      })
      .filter((d) => d.expected || d.onDevice);
    const [profile] = await db.select(profileColumns).from(employees).where(eq(employees.id, id));
    const [manager] = profile?.managerId ? await db.select({ nameEn: employees.nameEn }).from(employees).where(eq(employees.id, profile.managerId)) : [];
    const [photo] = await db.select({ updatedAt: employeePhotos.updatedAt }).from(employeePhotos).where(eq(employeePhotos.employeeId, id));
    const [account] = await db
      .select({ id: users.id, email: users.email, active: users.active, lastLoginAt: users.lastLoginAt, mustChangePassword: users.mustChangePassword })
      .from(users)
      .where(eq(users.employeeId, id));
    return {
      ...emp,
      ...profile,
      managerName: manager?.nameEn ?? null,
      photoUpdatedAt: photo?.updatedAt ?? null,
      account: account ?? null,
      devices: onDevices,
    };
  });

  app.post("/api/employees", guard, async (req) => {
    const body = createBody.parse(req.body);
    const [row] = await db.insert(employees).values(body).returning({ id: employees.id });
    await audit(ctx, currentUser(req), "employee.create", "employee", row!.id, { code: body.code, nameEn: body.nameEn });
    void ctx.integrations?.emitEmployee("employee.created", row!.id);
    return row;
  });

  app.patch("/api/employees/:id", guard, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = patchBody.parse(req.body);
    if (body.status === "active") body.leftOn = null;
    await checkManager(db, id, body.managerId);
    const [row] = await db
      .update(employees)
      .set({ ...body, updatedAt: new Date() })
      .where(eq(employees.id, id))
      .returning({ id: employees.id });
    if (!row) throw notFound("Employee");
    await audit(ctx, currentUser(req), "employee.update", "employee", id, body);
    void ctx.integrations?.emitEmployee("employee.updated", id);
    return row;
  });

  /** Put the employee on devices: the given ones, or every approved device of their branch. */
  app.post("/api/employees/:id/push", guard, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = pushBody.parse(req.body ?? {});
    const [emp] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
    if (!emp) throw notFound("Employee");
    if (!emp.deviceUserId) throw new HttpError(400, "Give this employee a device ID first.");
    if (emp.status !== "active") throw new HttpError(400, "This employee has left; they are not added to devices.");
    let serials = body.serials;
    if (!serials) {
      if (!emp.branchId) throw new HttpError(400, "Choose the employee's branch, or pick devices.");
      const rows = await db
        .select({ serial: devices.serial })
        .from(devices)
        .where(and(eq(devices.branchId, emp.branchId), eq(devices.status, "approved")));
      serials = rows.map((r) => r.serial);
      if (serials.length === 0) throw new HttpError(400, "No device is assigned to this employee's branch yet.");
    }
    const results = [];
    for (const serial of serials) results.push(await pushToDevice(gateway, ctx, serial, { deviceUserId: emp.deviceUserId, nameEn: emp.nameEn }));
    await audit(ctx, currentUser(req), "employee.push", "employee", id, { results });
    return { results };
  });

  /**
   * Copy fingerprints and face from one device to others, so the person can punch
   * there without enrolling again (moving branch, a new device). Templates are read
   * from the source and written to each target; the person is added to a target first if needed.
   */
  app.post("/api/employees/:id/copy-biometrics", guard, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z.object({ from: z.string().min(1).max(64), to: z.array(z.string().min(1).max(64)).min(1).max(50) }).strict().parse(req.body);
    const [emp] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
    if (!emp) throw notFound("Employee");
    if (!emp.deviceUserId) throw new HttpError(400, "Give this employee a device ID first.");
    const source = gateway.getSession(body.from);
    if (!source) throw new HttpError(409, "The device to copy from is offline.", "disconnected");
    const user = await getUser(source, emp.deviceUserId);
    if (!user) throw new HttpError(400, "This person is not on the device to copy from.");
    const fingers: { no: number; data: string }[] = [];
    for (const no of user.fingers) {
      const data = await getFingerTemplate(source, emp.deviceUserId, no);
      if (data) fingers.push({ no, data });
    }
    const face = user.faceEnrolled ? await getFaceTemplate(source, emp.deviceUserId) : null;
    if (!fingers.length && !face) throw new HttpError(400, "No fingerprint or face is enrolled for this person on that device.");

    const results: { serial: string; ok: boolean; fingers: number; face: boolean; error?: string }[] = [];
    for (const serial of body.to.filter((s) => s !== body.from)) {
      const target = gateway.getSession(serial);
      if (!target) {
        results.push({ serial, ok: false, fingers: 0, face: false, error: "Device is offline." });
        continue;
      }
      try {
        if (!(await getUser(target, emp.deviceUserId))) {
          await setUser(target, { userId: emp.deviceUserId, name: deviceName(emp.nameEn), allowNoCertificate: true });
        }
        const privilege = typeof user.privilege === "string" ? user.privilege : "User";
        for (const f of fingers) await setFingerTemplate(target, emp.deviceUserId, f.no, f.data, privilege);
        if (face) await setFaceTemplate(target, emp.deviceUserId, face, privilege);
        await refreshDeviceUser(target, ctx.store, emp.deviceUserId);
        ctx.live.publish({ type: "users", serial });
        results.push({ serial, ok: true, fingers: fingers.length, face: !!face });
      } catch (err) {
        const busy = err instanceof CommandError && err.code === "timeout";
        results.push({ serial, ok: false, fingers: 0, face: false, error: busy ? "Device did not answer (menu open?)." : (err as Error).message });
      }
    }
    await audit(ctx, currentUser(req), "employee.copy_biometrics", "employee", id, { from: body.from, results });
    return { fingers: fingers.length, face: !!face, results };
  });

  /**
   * Create employee records for people enrolled on a device who are not employees yet.
   * Their device ID becomes both the device ID and the employee number.
   */
  app.post("/api/employees/import", guard, async (req) => {
    const { serial } = importBody.parse(req.body);
    const [device] = await db.select().from(devices).where(eq(devices.serial, serial)).limit(1);
    if (!device) throw notFound("Device");
    const onDevice = await db.select().from(deviceUsers).where(eq(deviceUsers.deviceId, device.id));
    const known = new Set(
      (await db.select({ id: employees.deviceUserId }).from(employees).where(isNotNull(employees.deviceUserId))).map((r) => r.id),
    );
    const usedCodes = new Set((await db.select({ code: employees.code }).from(employees)).map((r) => r.code));
    const toCreate = onDevice
      .filter((u) => !known.has(u.userId))
      .map((u) => ({
        code: usedCodes.has(u.userId) ? `D-${u.userId}` : u.userId,
        deviceUserId: u.userId,
        nameEn: u.name.trim() || `Device user ${u.userId}`,
        branchId: device.branchId,
      }));
    const made = toCreate.length > 0 ? await db.insert(employees).values(toCreate).returning({ id: employees.id }) : [];
    for (const m of made) void ctx.integrations?.emitEmployee("employee.created", m.id);
    await audit(ctx, currentUser(req), "employee.import", "device", serial, { created: toCreate.length });
    return { created: toCreate.length };
  });

  /**
   * Add or update many employees at once, matched by employee number. Branch,
   * department and designation are given by name and created when new.
   * With dryRun nothing is saved; with any problem nothing is saved either.
   */
  app.post("/api/employees/bulk", { ...guard, bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const body = bulkBody.parse(req.body);
    const existing = await db.select({ id: employees.id, code: employees.code, deviceUserId: employees.deviceUserId }).from(employees);
    const byCode = new Map(existing.map((e) => [e.code.toLowerCase(), e]));
    const org = {
      branches: await db.select().from(branches),
      departments: await db.select().from(departments),
      designations: await db.select().from(designations),
    };
    const problems: { row: number; message: string }[] = [];
    const willCreate = { branches: new Set<string>(), departments: new Set<string>(), designations: new Set<string>() };
    const seenCodes = new Set<string>();
    const seenDeviceIds = new Map<string, number>();
    const plans: { row: number; id: number | null; values: Record<string, unknown>; names: { branch?: string; department?: string; designation?: string } }[] = [];

    body.rows.forEach((raw, i) => {
      const row = i + 1;
      const { branch, department, designation, ...fields } = raw;
      const code = (fields.code ?? "").trim();
      if (!code) return problems.push({ row, message: "Employee number is missing." });
      if (seenCodes.has(code.toLowerCase())) return problems.push({ row, message: `Employee number ${code} is in the list twice.` });
      seenCodes.add(code.toLowerCase());
      const match = byCode.get(code.toLowerCase());
      const parsed = (match ? patchBody : createBody).safeParse(Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== "")));
      if (!parsed.success) return problems.push({ row, message: parsed.error.issues.map((x) => `${x.path.join(".") || "row"}: ${x.message}`).join(" ") });
      const values = parsed.data as Record<string, unknown>;
      // Matched by number, ignoring case: an update never changes the number itself.
      if (match) delete values.code;
      const deviceId = values.deviceUserId as string | null | undefined;
      if (deviceId) {
        const owner = existing.find((e) => e.deviceUserId === deviceId);
        if (owner && owner.id !== match?.id) return problems.push({ row, message: `Device ID ${deviceId} already belongs to ${owner.code}.` });
        if (seenDeviceIds.has(deviceId)) return problems.push({ row, message: `Device ID ${deviceId} is also on row ${seenDeviceIds.get(deviceId)}.` });
        seenDeviceIds.set(deviceId, row);
      }
      const names: { branch?: string; department?: string; designation?: string } = {};
      for (const [kind, name] of [["branches", branch], ["departments", department], ["designations", designation]] as const) {
        const clean = name?.trim();
        if (!clean) continue;
        const key = kind === "branches" ? "branch" : kind === "departments" ? "department" : "designation";
        names[key] = clean;
        if (!org[kind].some((o) => o.name.toLowerCase() === clean.toLowerCase())) willCreate[kind].add(clean);
      }
      plans.push({ row, id: match?.id ?? null, values, names });
    });

    const summary = {
      created: plans.filter((p) => p.id === null).length,
      updated: plans.filter((p) => p.id !== null).length,
      newBranches: [...willCreate.branches],
      newDepartments: [...willCreate.departments],
      newDesignations: [...willCreate.designations],
      problems,
    };
    if (body.dryRun || problems.length) return { ...summary, saved: false };

    const changed: { id: number; created: boolean }[] = [];
    await db.transaction(async (tx) => {
      const ids: Record<"branches" | "departments" | "designations", Map<string, number>> = {
        branches: new Map(org.branches.map((o) => [o.name.toLowerCase(), o.id])),
        departments: new Map(org.departments.map((o) => [o.name.toLowerCase(), o.id])),
        designations: new Map(org.designations.map((o) => [o.name.toLowerCase(), o.id])),
      };
      const tables = { branches, departments, designations };
      for (const kind of ["branches", "departments", "designations"] as const) {
        for (const name of willCreate[kind]) {
          const [created] = await tx.insert(tables[kind]).values({ name }).returning({ id: tables[kind].id });
          ids[kind].set(name.toLowerCase(), created!.id);
        }
      }
      for (const plan of plans) {
        const values = { ...plan.values };
        if (plan.names.branch) values.branchId = ids.branches.get(plan.names.branch.toLowerCase());
        if (plan.names.department) values.departmentId = ids.departments.get(plan.names.department.toLowerCase());
        if (plan.names.designation) values.designationId = ids.designations.get(plan.names.designation.toLowerCase());
        if (plan.id === null) {
          const [made] = await tx.insert(employees).values(values as typeof employees.$inferInsert).returning({ id: employees.id });
          changed.push({ id: made!.id, created: true });
        } else {
          await tx.update(employees).set({ ...values, updatedAt: new Date() }).where(eq(employees.id, plan.id));
          changed.push({ id: plan.id, created: false });
        }
      }
    });
    await audit(ctx, currentUser(req), "employee.bulk", "employee", null, { created: summary.created, updated: summary.updated });
    for (const c of changed) void ctx.integrations?.emitEmployee(c.created ? "employee.created" : "employee.updated", c.id);
    return { ...summary, saved: true };
  });
}
