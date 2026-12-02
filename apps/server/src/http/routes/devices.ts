import { isNotNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { PRIVILEGES } from "@opentipsoi/protocol";
import { employees } from "../../db/schema.js";
import {
  cancelRemoteEnroll,
  deleteUser,
  getDeviceInfo,
  getDeviceStatus,
  setUser,
  startRemoteEnroll,
} from "../../devices/commands.js";
import { CommandError } from "../../devices/session.js";
import { HistoryImporter } from "../../devices/history.js";
import { refreshDeviceUser, syncDeviceUsers } from "../../devices/sync.js";
import { audit, currentUser, EVERYONE, HttpError, MANAGERS, notFound, OWNER, requireRole, type AppContext } from "../context.js";

const serialParams = z.object({ serial: z.string().min(1).max(64) });
const userParams = serialParams.extend({ userId: z.string().regex(/^\d{1,8}$/) });

const devicePatch = z
  .object({
    name: z.string().max(100).nullable(),
    status: z.enum(["pending", "approved", "blocked"]),
    branchId: z.number().int().positive().nullable(),
    commPassword: z.string().max(64).nullable(),
    allowSerialAsToken: z.boolean(),
    allowedIps: z.string().max(500).nullable(),
    utcOffsetMinutes: z.number().int().min(-720).max(840),
  })
  .partial()
  .strict();

const userBody = z
  .object({
    name: z.string().min(1).max(24),
    privilege: z.enum(PRIVILEGES),
    enabled: z.boolean(),
    card: z.string().regex(/^\d{1,20}$/).nullable(),
    password: z.string().regex(/^\d{1,8}$/).nullable(),
    allowNoCertificate: z.boolean(),
  })
  .partial()
  .strict();

const enrollBody = z.object({
  kind: z.enum(["face", "finger", "card"]),
  fingerNo: z.number().int().min(0).max(9).optional(),
});

/** Commands the diagnostic endpoint refuses because they erase data or change firmware. */
const DESTRUCTIVE_COMMAND = /empty|clear|delete|remove|reset|format|firmware|upgrade|reboot|initial/i;
const rawBody = z.object({
  request: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{1,63}$/),
  fields: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/), z.string().max(1000)).default({}),
  timeoutMs: z.number().int().min(1000).max(60_000).default(15_000),
});

function publicDevice<T extends { tokenHash: string | null; commPassword: string | null }>(d: T) {
  const { tokenHash: _t, commPassword, ...rest } = d;
  return { ...rest, hasCommPassword: commPassword !== null };
}

export function registerDevices(app: FastifyInstance, ctx: AppContext) {
  const { gateway, store, live, db } = ctx;
  const anyone = { preHandler: requireRole(EVERYONE) };
  const managers = { preHandler: requireRole(MANAGERS) };

  const online = (serial: string) => {
    const session = gateway.getSession(serial);
    if (!session) throw new CommandError(`device ${serial} is not connected`, "disconnected");
    return session;
  };
  const knownDevice = async (serial: string) => {
    const device = await store.findDevice(serial);
    if (!device) throw notFound("Device");
    return device;
  };

  app.get("/api/devices", anyone, async () => {
    const onlineSet = new Set(gateway.onlineSerials());
    return (await store.listDevices()).map((d) => ({ ...publicDevice(d), online: onlineSet.has(d.serial) }));
  });

  app.patch("/api/devices/:serial", managers, async (req) => {
    const { serial } = serialParams.parse(req.params);
    const patch = devicePatch.parse(req.body);
    const updated = await store.updateDevice(serial, patch);
    if (!updated) throw notFound("Device");
    // A blocked device must not keep a live connection.
    if (updated.status !== "approved") gateway.getSession(serial)?.close(`device ${updated.status}`);
    live.publish({ type: "devices" });
    const { commPassword: _secret, ...logged } = patch;
    await audit(ctx, currentUser(req), patch.status ? `device.${patch.status === "approved" ? "approve" : patch.status}` : "device.update", "device", serial, {
      ...logged,
      ...(patch.commPassword !== undefined ? { commPassword: "changed" } : {}),
    });
    return publicDevice(updated);
  });

  app.get("/api/devices/:serial/status", anyone, async (req) => getDeviceStatus(online(serialParams.parse(req.params).serial)));
  app.get("/api/devices/:serial/info", anyone, async (req) => getDeviceInfo(online(serialParams.parse(req.params).serial)));

  /** Our saved copy of the device's users. Works while the device is offline. */
  app.get("/api/devices/:serial/users", anyone, async (req) => {
    const device = await knownDevice(serialParams.parse(req.params).serial);
    return store.listDeviceUsers(device.id);
  });

  /**
   * Device users matched with employees: who on the device is not an employee yet,
   * which employees of the device's branch are missing, and who has left but is still enrolled.
   */
  app.get("/api/devices/:serial/people", anyone, async (req) => {
    const device = await knownDevice(serialParams.parse(req.params).serial);
    const onDevice = await store.listDeviceUsers(device.id);
    const staff = await db
      .select({
        id: employees.id,
        code: employees.code,
        deviceUserId: employees.deviceUserId,
        nameEn: employees.nameEn,
        nameBn: employees.nameBn,
        status: employees.status,
        branchId: employees.branchId,
      })
      .from(employees)
      .where(isNotNull(employees.deviceUserId));
    const byDeviceId = new Map(staff.map((e) => [e.deviceUserId!, e]));
    const present = new Set(onDevice.map((u) => u.userId));
    const people = onDevice.map((u) => ({ ...u, employee: byDeviceId.get(u.userId) ?? null }));
    const missing =
      device.branchId === null
        ? []
        : staff.filter((e) => e.status === "active" && e.branchId === device.branchId && !present.has(e.deviceUserId!));
    return {
      people,
      notEmployees: people.filter((p) => !p.employee).length,
      leftButEnrolled: people.filter((p) => p.employee?.status === "left").length,
      missing,
    };
  });

  /* ---------------- Stored log history ---------------- */

  const history = new HistoryImporter(gateway, store, ctx.logger, (job) => live.publish({ type: "history", job }));
  const historyBody = z
    .object({
      from: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-01-01.")
        .nullable()
        .optional(),
      resume: z.boolean().optional(),
    })
    .strict();

  app.get("/api/devices/:serial/history", anyone, async (req) => {
    const { serial } = serialParams.parse(req.params);
    await knownDevice(serial);
    return { job: history.get(serial) };
  });

  /** Read punches stored on the device (all, or from a date) into OpenTipsoi. */
  app.post("/api/devices/:serial/history", managers, async (req) => {
    const { serial } = serialParams.parse(req.params);
    const body = historyBody.parse(req.body ?? {});
    const device = await knownDevice(serial);
    if (device.status !== "approved") throw new HttpError(400, "Approve the device first.");
    let job;
    try {
      job = history.start(serial, { from: body.from ?? null, resume: body.resume });
    } catch (err) {
      if (err instanceof CommandError) throw err;
      throw new HttpError(409, (err as Error).message);
    }
    await audit(ctx, currentUser(req), "device.history", "device", serial, { from: body.from ?? "all", resume: !!body.resume });
    return { job };
  });

  app.post("/api/devices/:serial/history/stop", managers, async (req) => {
    const { serial } = serialParams.parse(req.params);
    history.stop(serial);
    return { ok: true };
  });

  /** Download the user list from the device now. */
  app.post("/api/devices/:serial/users/sync", anyone, async (req) => {
    const { serial } = serialParams.parse(req.params);
    const users = await syncDeviceUsers(online(serial), store);
    live.publish({ type: "users", serial });
    return users;
  });

  app.put("/api/devices/:serial/users/:userId", anyone, async (req, reply) => {
    const { serial, userId } = userParams.parse(req.params);
    const body = userBody.parse(req.body);
    const session = online(serial);
    await setUser(session, { userId, ...body });
    await refreshDeviceUser(session, store, userId);
    live.publish({ type: "users", serial });
    await audit(ctx, currentUser(req), "device.user.set", "device", serial, {
      userId,
      name: body.name,
      card: body.card === undefined ? undefined : body.card ? "set" : "removed",
      pin: body.password === undefined ? undefined : body.password ? "set" : "removed",
    });
    return reply.code(204).send();
  });

  app.delete("/api/devices/:serial/users/:userId", anyone, async (req, reply) => {
    const { serial, userId } = userParams.parse(req.params);
    const session = online(serial);
    await deleteUser(session, userId);
    await store.removeDeviceUser(session.device!.id, userId);
    live.publish({ type: "users", serial });
    await audit(ctx, currentUser(req), "device.user.delete", "device", serial, { userId });
    return reply.code(204).send();
  });

  app.post("/api/devices/:serial/users/:userId/enroll", anyone, async (req) => {
    const { serial, userId } = userParams.parse(req.params);
    const body = enrollBody.parse(req.body);
    const resultCode = await startRemoteEnroll(online(serial), { userId, ...body });
    await audit(ctx, currentUser(req), "device.enroll", "device", serial, { userId, kind: body.kind, resultCode });
    return { resultCode };
  });

  app.post("/api/devices/:serial/enroll/cancel", anyone, async (req) => ({
    resultCode: await cancelRemoteEnroll(online(serialParams.parse(req.params).serial)),
  }));

  if (ctx.enableRawCommands) {
    app.log.warn("ENABLE_RAW_COMMANDS is on: diagnostic device commands are available to owners");
    app.post("/api/devices/:serial/raw", { preHandler: requireRole(OWNER) }, async (req) => {
      const { serial } = serialParams.parse(req.params);
      const body = rawBody.parse(req.body);
      const readOnly = /^Get[A-Z]/.test(body.request);
      if ((!readOnly && DESTRUCTIVE_COMMAND.test(body.request)) || body.fields.Type === "Delete") {
        throw new HttpError(400, `Refusing possibly destructive command ${body.request}.`);
      }
      const started = Date.now();
      try {
        const answer = await online(serial).request(body.request, body.fields, body.timeoutMs, { acceptAny: true, allowFail: true });
        return { ms: Date.now() - started, reply: answer };
      } catch (err) {
        if (err instanceof CommandError && err.code === "timeout") return { ms: Date.now() - started, reply: null, note: "no answer" };
        throw err;
      }
    });
  }
}
