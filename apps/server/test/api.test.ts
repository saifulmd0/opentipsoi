import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { eq } from "drizzle-orm";
import type { Database } from "../src/db/index.js";
import { PgDeviceStore } from "../src/db/pg-store.js";
import { devices, punches } from "../src/db/schema.js";
import { DeviceGateway } from "../src/devices/gateway.js";
import { buildApi } from "../src/http/api.js";
import { PushAlerts } from "../src/notify/push.js";
import { LiveEvents, wireLiveEvents } from "../src/live.js";
import { codeAt, currentStep } from "../src/auth/totp.js";
import { runScheduledAlerts, transport } from "../src/notify/service.js";
import { P205Simulator } from "../src/sim/p205-simulator.js";
import { Integrations, signWebhook } from "../src/integrations/service.js";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { databaseAvailable, freshDatabase } from "./helpers/testdb.js";

const available = await databaseAvailable();
const SETUP_KEY = "test-setup-key-0123456789abcdef";
const OWNER = { email: "owner@example.com", password: "correct horse battery" };
const SERIAL = "P20500042";

describe.skipIf(!available)("API with PostgreSQL", () => {
  let app: FastifyInstance;
  let gateway: DeviceGateway;
  let closeDb: () => Promise<void>;
  let sim: P205Simulator;
  let ownerCookie = "";
  let db: Database;
  let integrations: Integrations;
  // Push alerts go to this list instead of a real push service.
  const pushed: { endpoint: string; message: { title: string; body: string; url: string } }[] = [];
  let pushFails: number | null = null;

  beforeAll(async () => {
    const fresh = await freshDatabase();
    db = fresh.db;
    const client = fresh.client;
    closeDb = () => client.end({ timeout: 2 });
    const logger = pino({ level: "silent" });
    const store = new PgDeviceStore(db);
    const live = new LiveEvents();
    gateway = new DeviceGateway({ store, logger, autoApprove: true, idleTimeoutMs: 60_000, defaultUtcOffsetMinutes: 360 });
    const { port } = await gateway.listen(0, "127.0.0.1");
    wireLiveEvents(gateway, store, live, logger);
    integrations = new Integrations({ db, logger, secret: SETUP_KEY, allowLoopback: true });
    integrations.wireGateway(gateway);
    const push = new PushAlerts({
      db,
      logger,
      send: (async (sub: { endpoint: string }, payload: string) => {
        if (pushFails) throw Object.assign(new Error("gone"), { statusCode: pushFails });
        pushed.push({ endpoint: sub.endpoint, message: JSON.parse(payload) });
        return { statusCode: 201, body: "", headers: {} };
      }) as unknown as ConstructorParameters<typeof PushAlerts>[0]["send"],
    });
    push.wireGateway(gateway);
    app = buildApi({ db, gateway, store, live, logger, adminToken: SETUP_KEY, integrations, push });
    await app.ready();
    sim = new P205Simulator({
      url: `ws://127.0.0.1:${port}`,
      serial: SERIAL,
      users: [
        { userId: "600045", name: "Md Mehidi Hasan", card: "731774", fingers: [0] },
        { userId: "600478", name: "Md Shamsuddin Sobuj", card: "573512", fingers: [0, 2] },
      ],
    });
  });

  afterAll(async () => {
    await sim?.close();
    await app?.close();
    await gateway?.close();
    await closeDb?.();
  });

  /** Call the API as a signed-in browser (cookie + CSRF header). */
  const call = (method: string, url: string, body?: unknown, cookie = ownerCookie) =>
    app.inject({
      method: method as "GET",
      url,
      payload: body as object,
      headers: { ...(cookie ? { cookie: `ot_session=${cookie}` } : {}), ...(method === "GET" ? {} : { "x-opentipsoi": "1" }) },
    });
  const sessionCookie = (res: LightMyRequestResponse) => res.cookies.find((c) => c.name === "ot_session")?.value ?? "";
  const waitFor = async (check: () => Promise<boolean>, ms = 3000) => {
    const end = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > end) throw new Error("condition not met in time");
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  describe("first run and sign-in", () => {
    it("asks for setup on a new install", async () => {
      expect((await call("GET", "/api/auth/status", undefined, "")).json()).toMatchObject({ needsSetup: true, user: null });
    });

    it("needs the setup key to create the owner", async () => {
      const bad = await call("POST", "/api/auth/setup", { setupKey: "wrong", company: "Nogor", name: "Saiful", email: OWNER.email, password: OWNER.password }, "");
      expect(bad.statusCode).toBe(403);
      const weak = await call("POST", "/api/auth/setup", { setupKey: SETUP_KEY, company: "Nogor", name: "Saiful", email: OWNER.email, password: "short" }, "");
      expect(weak.statusCode).toBe(400);
      const ok = await call("POST", "/api/auth/setup", { setupKey: SETUP_KEY, company: "Nogor", name: "Saiful", email: OWNER.email, password: OWNER.password }, "");
      expect(ok.statusCode).toBe(200);
      ownerCookie = sessionCookie(ok);
      expect(ownerCookie).not.toBe("");
      expect(ok.cookies.find((c) => c.name === "ot_session")).toMatchObject({ httpOnly: true, sameSite: "Lax" });
    });

    it("refuses a second setup", async () => {
      const again = await call("POST", "/api/auth/setup", { setupKey: SETUP_KEY, company: "X", name: "X", email: "x@example.com", password: OWNER.password }, "");
      expect(again.statusCode).toBe(409);
      expect((await call("GET", "/api/auth/status")).json()).toMatchObject({
        needsSetup: false,
        user: { email: OWNER.email, role: "owner" },
        company: { name: "Nogor" },
      });
    });

    it("shows times in 12-hour form unless the company picks 24-hour", async () => {
      expect((await call("GET", "/api/auth/status")).json().company.timeFormat).toBe("12h");
      expect((await call("PATCH", "/api/org/company", { timeFormat: "13h" })).statusCode).toBe(400);
      expect((await call("PATCH", "/api/org/company", { timeFormat: "24h" })).statusCode).toBe(200);
      expect((await call("GET", "/api/auth/status")).json().company.timeFormat).toBe("24h");
      expect((await call("GET", "/api/org")).json().company.timeFormat).toBe("24h");
      expect((await call("PATCH", "/api/org/company", { timeFormat: "12h" })).statusCode).toBe(200);
      expect((await call("GET", "/api/org")).json().company.timeFormat).toBe("12h");
    });

    it("signs in with the right password and refuses a wrong one", async () => {
      expect((await call("POST", "/api/auth/login", { email: OWNER.email, password: "nope" }, "")).statusCode).toBe(401);
      const res = await call("POST", "/api/auth/login", { email: "OWNER@example.com", password: OWNER.password }, "");
      expect(res.statusCode).toBe(200);
      expect(sessionCookie(res)).not.toBe("");
    });

    it("locks out an email after 10 failed attempts", async () => {
      for (let i = 0; i < 10; i++) await call("POST", "/api/auth/login", { email: "guess@example.com", password: `x${i}` }, "");
      const res = await call("POST", "/api/auth/login", { email: "guess@example.com", password: "x" }, "");
      expect(res.statusCode).toBe(429);
    });

    it("requires sign-in for data and the CSRF header for changes", async () => {
      expect((await call("GET", "/api/employees", undefined, "")).statusCode).toBe(401);
      const noHeader = await app.inject({ method: "POST", url: "/api/org/departments", payload: { name: "X" }, headers: { cookie: `ot_session=${ownerCookie}` } });
      expect(noHeader.statusCode).toBe(403);
    });

    it("still accepts the API key for scripts", async () => {
      const res = await app.inject({ method: "GET", url: "/api/devices", headers: { authorization: `Bearer ${SETUP_KEY}` } });
      expect(res.statusCode).toBe(200);
    });

    it("signs out", async () => {
      const login = await call("POST", "/api/auth/login", OWNER, "");
      const cookie = sessionCookie(login);
      expect((await call("POST", "/api/auth/logout", {}, cookie)).statusCode).toBe(200);
      expect((await call("GET", "/api/employees", undefined, cookie)).statusCode).toBe(401);
    });
  });

  describe("team and roles", () => {
    let hrCookie = "";
    let hrId = 0;

    it("adds an HR account with a temporary password that must be changed", async () => {
      const res = await call("POST", "/api/team", { name: "Rina HR", email: "hr@example.com", role: "hr" });
      expect(res.statusCode).toBe(200);
      const { user, temporaryPassword } = res.json();
      hrId = user.id;
      expect(temporaryPassword).toMatch(/^[a-z]+-\d{4}-[a-z]+-[a-z]+$/);
      const login = await call("POST", "/api/auth/login", { email: "hr@example.com", password: temporaryPassword }, "");
      hrCookie = sessionCookie(login);
      expect(login.json().user.mustChangePassword).toBe(true);
      expect((await call("GET", "/api/employees", undefined, hrCookie)).json().code).toBe("password_change_required");
      const changed = await call("POST", "/api/auth/password", { current: temporaryPassword, next: "a much better password" }, hrCookie);
      expect(changed.statusCode).toBe(200);
      expect((await call("GET", "/api/employees", undefined, hrCookie)).statusCode).toBe(200);
    });

    it("changes sign-in emails: your own with your password, or a team member's as an owner", async () => {
      expect((await call("POST", "/api/auth/email", { email: "rina@example.com", password: "wrong password" }, hrCookie)).statusCode).toBe(400);
      expect((await call("POST", "/api/auth/email", { email: OWNER.email, password: "a much better password" }, hrCookie)).statusCode).toBe(409);
      const own = await call("POST", "/api/auth/email", { email: "Rina@Example.com", password: "a much better password" }, hrCookie);
      expect(own.json()).toMatchObject({ ok: true, email: "rina@example.com" });
      expect((await call("POST", "/api/auth/login", { email: "rina@example.com", password: "a much better password" }, "")).statusCode).toBe(200);
      const fixed = await call("PATCH", `/api/team/${hrId}`, { email: "hr@example.com" });
      expect(fixed.json()).toMatchObject({ email: "hr@example.com" });
      expect((await call("PATCH", `/api/team/${hrId}`, { email: "not an email" })).statusCode).toBe(400);
    });

    it("limits what HR can do", async () => {
      expect((await call("GET", "/api/team", undefined, hrCookie)).statusCode).toBe(403);
      expect((await call("PATCH", `/api/devices/${SERIAL}`, { status: "blocked" }, hrCookie)).statusCode).toBe(403);
      expect((await call("POST", "/api/org/departments", { name: "Sales" }, hrCookie)).statusCode).toBe(403);
      expect((await call("GET", "/api/activity", undefined, hrCookie)).statusCode).toBe(403);
    });

    it("sums up the system for Today, showing payroll and the system only to those allowed", async () => {
      const owner = (await call("GET", "/api/overview")).json();
      expect(owner.people).toMatchObject({ active: expect.any(Number), notOnDevice: expect.any(Number) });
      expect(owner.attendance).toHaveProperty("rate");
      expect(owner.leave).toMatchObject({ pending: expect.any(Number), upcoming: expect.any(Array) });
      expect(owner.payroll).toMatchObject({ latest: null, lastMonthStatus: "none" });
      expect(owner.system).toMatchObject({ version: expect.any(String), lastBackupAt: null, emailAlerts: false });
      const hr = (await call("GET", "/api/overview", undefined, hrCookie)).json();
      expect(hr.payroll).toBeNull();
      expect(hr.system).toBeNull();
      expect((await call("GET", "/api/overview", undefined, "")).statusCode).toBe(401);
    });

    it("keeps at least one active owner and stops self-lockout", async () => {
      const team = (await call("GET", "/api/team")).json() as { id: number; role: string }[];
      const owner = team.find((u) => u.role === "owner")!;
      expect((await call("PATCH", `/api/team/${owner.id}`, { active: false })).statusCode).toBe(400);
      expect((await call("PATCH", `/api/team/${owner.id}`, { role: "hr" })).statusCode).toBe(400);
    });

    it("signs a deactivated account out at once", async () => {
      expect((await call("PATCH", `/api/team/${hrId}`, { active: false })).statusCode).toBe(200);
      expect((await call("GET", "/api/employees", undefined, hrCookie)).statusCode).toBe(401);
    });
  });

  describe("company structure", () => {
    it("creates, renames and refuses duplicates", async () => {
      const branch = (await call("POST", "/api/org/branches", { name: "Nogor HQ", address: "Dhaka" })).json();
      expect(branch).toMatchObject({ name: "Nogor HQ", address: "Dhaka" });
      expect((await call("POST", "/api/org/branches", { name: "Nogor HQ" })).json()).toMatchObject({ code: "duplicate", error: "A branch with that name already exists." });
      await call("POST", "/api/org/departments", { name: "Engineering" });
      await call("POST", "/api/org/designations", { name: "Engineer" });
      expect((await call("PATCH", "/api/org/departments/999", { name: "X" })).statusCode).toBe(404);
      const org = (await call("GET", "/api/org")).json();
      expect(org.branches.map((b: { name: string }) => b.name)).toEqual(["Nogor HQ"]);
      expect(org.departments.map((b: { name: string }) => b.name)).toEqual(["Engineering"]);
    });
  });

  describe("employees", () => {
    it("creates employees and refuses duplicate numbers and device IDs", async () => {
      const org = (await call("GET", "/api/org")).json();
      const res = await call("POST", "/api/employees", {
        code: "EMP-001",
        deviceUserId: "000777",
        nameEn: "Rahim Uddin",
        nameBn: "রহিম উদ্দিন",
        departmentId: org.departments[0].id,
        joinedOn: "2026-01-15",
        email: "",
      });
      expect(res.statusCode).toBe(200);
      const dupCode = await call("POST", "/api/employees", { code: "EMP-001", nameEn: "Someone" });
      expect(dupCode.json()).toMatchObject({ error: "That employee number is already used." });
      const dupDevice = await call("POST", "/api/employees", { code: "EMP-002", deviceUserId: "777", nameEn: "Someone" });
      expect(dupDevice.json()).toMatchObject({ error: "That device ID already belongs to another employee." });
      const badId = await call("POST", "/api/employees", { code: "EMP-003", deviceUserId: "12ab", nameEn: "Someone" });
      expect(badId.statusCode).toBe(400);
    });

    it("lists with search across English, Bangla, number and device ID", async () => {
      for (const q of ["rahim", "রহিম", "EMP-001", "777"]) {
        const list = (await call("GET", `/api/employees?search=${encodeURIComponent(q)}`)).json();
        expect(list.map((e: { code: string }) => e.code)).toEqual(["EMP-001"]);
      }
      const [emp] = (await call("GET", "/api/employees")).json();
      expect(emp).toMatchObject({ deviceUserId: "777", department: "Engineering", status: "active" });
    });

    it("marks someone as left and hides them from the default list", async () => {
      const [emp] = (await call("GET", "/api/employees?search=EMP-001")).json();
      await call("PATCH", `/api/employees/${emp.id}`, { status: "left", leftOn: "2026-11-30" });
      expect((await call("GET", "/api/employees")).json()).toHaveLength(0);
      expect((await call("GET", "/api/employees?status=left")).json()).toHaveLength(1);
      await call("PATCH", `/api/employees/${emp.id}`, { status: "active" });
    });
  });

  describe("employees and devices", () => {
    it("imports the people already enrolled on a device", async () => {
      expect(await sim.connect()).toBe("online");
      await waitFor(async () => (await call("GET", `/api/devices/${SERIAL}/users`)).json().length === 2);
      const org = (await call("GET", "/api/org")).json();
      await call("PATCH", `/api/devices/${SERIAL}`, { branchId: org.branches[0].id, name: "Office P205" });

      const before = (await call("GET", `/api/devices/${SERIAL}/people`)).json();
      expect(before.notEmployees).toBe(2);

      expect((await call("POST", "/api/employees/import", { serial: SERIAL })).json()).toEqual({ created: 2 });
      expect((await call("POST", "/api/employees/import", { serial: SERIAL })).json()).toEqual({ created: 0 });
      const after = (await call("GET", `/api/devices/${SERIAL}/people`)).json();
      expect(after.notEmployees).toBe(0);
      expect(after.people.map((p: { employee: { code: string } }) => p.employee.code).sort()).toEqual(["600045", "600478"]);
    });

    it("shows who is missing from the branch's device and adds them", async () => {
      const list = (await call("GET", "/api/employees?search=EMP-001")).json();
      const org = (await call("GET", "/api/org")).json();
      await call("PATCH", `/api/employees/${list[0].id}`, { branchId: org.branches[0].id, nameEn: "Rahim Uddin (Sr)" });
      const people = (await call("GET", `/api/devices/${SERIAL}/people`)).json();
      expect(people.missing.map((e: { code: string }) => e.code)).toEqual(["EMP-001"]);

      const push = (await call("POST", `/api/employees/${list[0].id}/push`, {})).json();
      expect(push.results).toEqual([{ serial: SERIAL, ok: true }]);
      expect(sim.users.get("777")?.name).toBe("Rahim Uddin (Sr)");
      expect((await call("GET", `/api/devices/${SERIAL}/people`)).json().missing).toEqual([]);

      const detail = (await call("GET", `/api/employees/${list[0].id}`)).json();
      expect(detail.devices).toEqual([expect.objectContaining({ serial: SERIAL, expected: true, onDevice: true, online: true })]);
    });

    it("sends only an English, 24-character name to the device", async () => {
      const res = await call("POST", "/api/employees", { code: "EMP-010", deviceUserId: "9010", nameEn: "Mohammad Abdullah Al Mamun Chowdhury", branchId: (await call("GET", "/api/org")).json().branches[0].id });
      await call("POST", `/api/employees/${res.json().id}/push`, {});
      expect(sim.users.get("9010")?.name).toBe("Mohammad Abdullah Al Mam");
    });

    it("sends punch alerts to staff devices that asked for them", async () => {
      const { publicKey } = (await call("GET", "/api/push/key")).json();
      expect(publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
      // The key is made once and kept.
      expect((await call("GET", "/api/push/key")).json().publicKey).toBe(publicKey);
      const endpoint = "https://push.example.com/send/owner-laptop";
      const keys = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
      expect((await call("POST", "/api/push/subscriptions", { endpoint: "http://insecure.example.com/x", keys })).statusCode).toBe(400);
      expect((await call("POST", "/api/push/subscriptions", { endpoint, keys, lang: "en" })).statusCode).toBe(200);
      expect((await call("POST", "/api/push/subscriptions/check", { endpoint })).json()).toEqual({ subscribed: true });

      expect((await call("POST", "/api/push/test")).json()).toEqual({ sent: 1, failed: 0 });
      expect(pushed.pop()).toMatchObject({ endpoint, message: { title: "Punch alerts are on" } });

    });

    it("names punches after the employee, and alerts staff who asked", async () => {
      await sim.punch("600045", { action: "FP" });
      const [punch] = (await call("GET", `/api/punches?device=${SERIAL}`)).json();
      expect(punch).toMatchObject({ deviceUserId: "600045", userName: "Md Mehidi Hasan", employeeId: expect.any(Number) });
      await waitFor(async () => pushed.length > 0);
      expect(pushed.pop()!.message).toMatchObject({ title: "Md Mehidi Hasan", body: expect.stringMatching(/^Punched at \d{1,2}:\d{2} (AM|PM)$/), url: "/punches" });
    });

    it("forgets a device the push service no longer knows", async () => {
      const endpoint = "https://push.example.com/send/owner-laptop";
      pushFails = 410;
      expect((await call("POST", "/api/push/test")).json()).toEqual({ sent: 0, failed: 1 });
      pushFails = null;
      expect((await call("POST", "/api/push/subscriptions/check", { endpoint })).json()).toEqual({ subscribed: false });
    });
  });

  describe("device history and copying people", () => {
    const at = (s: string) => new Date(`${s.replace(" ", "T")}:00+06:00`);
    const runHistory = async (body: object) => {
      expect((await call("POST", `/api/devices/${SERIAL}/history`, body)).statusCode).toBe(200);
      let job: { state: string; read: number; saved: number; duplicates: number; deviceLogCount: number };
      await waitFor(async () => {
        job = (await call("GET", `/api/devices/${SERIAL}/history`)).json().job;
        return job.state !== "running";
      });
      return job!;
    };

    it("reads punches stored on the device, once", async () => {
      sim.addStoredLogs([
        { userId: "600478", at: at("2026-10-01 09:01") },
        { userId: "600478", at: at("2026-10-02 08:59") },
        { userId: "600478", at: at("2026-10-03 09:20") },
      ]);
      const first = await runHistory({});
      // The live punch from earlier is on the device too: recognised, not stored again.
      expect(first).toMatchObject({ state: "done", saved: 3, duplicates: 1, read: 4, deviceLogCount: 4 });
      const punches = (await call("GET", `/api/punches?device=${SERIAL}&from=2026-10-01T00:00:00Z&to=2026-10-04T00:00:00Z`)).json();
      expect(punches.filter((p: { deviceUserId: string }) => p.deviceUserId === "600478")).toHaveLength(3);
      expect(await runHistory({})).toMatchObject({ saved: 0, duplicates: 4 });
      // From a date: the device skips older logs.
      expect(await runHistory({ from: "2026-10-02" })).toMatchObject({ read: 3, saved: 0 });
    });

    it("copies fingerprints and face to another device", async () => {
      const second = new P205Simulator({ url: sim.url, serial: "SIM-COPY", users: [] });
      try {
        expect(await second.connect()).toBe("online");
        sim.templates.set("600478:0", "FINGER-ZERO");
        sim.templates.set("600478:2", "FINGER-TWO");
        sim.templates.set("600478:face", "FACE-DATA");
        sim.users.get("600478")!.face = true;
        const [emp] = (await call("GET", "/api/employees?search=600478")).json();
        const res = (await call("POST", `/api/employees/${emp.id}/copy-biometrics`, { from: SERIAL, to: ["SIM-COPY"] })).json();
        expect(res).toMatchObject({ fingers: 2, face: true, results: [{ serial: "SIM-COPY", ok: true, fingers: 2, face: true }] });
        expect(second.users.get("600478")).toMatchObject({ fingers: [0, 2], face: true });
        expect(second.templates.get("600478:2")).toBe("FINGER-TWO");
      } finally {
        await second.close();
      }
    });
  });

  describe("activity log", () => {
    it("records who did what", async () => {
      const log = (await call("GET", "/api/activity?limit=200")).json() as { action: string; actor: string }[];
      const actions = log.map((l) => l.action);
      for (const a of ["setup", "team.create", "branches.create", "employee.create", "employee.import", "employee.push", "device.update"]) {
        expect(actions).toContain(a);
      }
      expect(log[0]!.actor).toContain(OWNER.email);
    });
  });

  describe("attendance", () => {
    let empId = 0;
    let hrCookie = "";
    /** A punch at a Dhaka wall-clock time, straight into the database. */
    const punchAt = async (userId: string, when: string) => {
      const [device] = await db.select().from(devices).where(eq(devices.serial, SERIAL));
      await db.insert(punches).values({ deviceId: device!.id, deviceUserId: userId, punchedAt: new Date(`${when.replace(" ", "T")}:00+06:00`), rawTime: `test ${when}` });
    };
    const dayRow = async (date: string, id = empId) =>
      ((await call("GET", `/api/attendance/day?date=${date}`)).json().rows as { employee: { id: number }; day: Record<string, unknown> }[]).find((r) => r.employee.id === id)!.day;

    it("starts with a General shift that applies to everyone", async () => {
      const list = (await call("GET", "/api/shifts")).json();
      expect(list).toEqual([expect.objectContaining({ name: "General", startTime: "09:00", endTime: "18:00", isDefault: true, weeklyOffDays: [5] })]);
      expect(list[0].people).toBeGreaterThan(0);
    });

    it("computes a day from punches, ignoring the device's in/out labels", async () => {
      empId = (await call("POST", "/api/employees", { code: "EMP-100", deviceUserId: "5100", nameEn: "Karim Mia", joinedOn: "2026-01-01" })).json().id;
      await punchAt("5100", "2026-11-30 08:55");
      await punchAt("5100", "2026-11-30 18:40");
      await punchAt("5100", "2026-11-29 09:40");
      await punchAt("5100", "2026-11-29 18:00");
      expect(await dayRow("2026-11-30")).toMatchObject({ status: "present", workedMinutes: 585 });
      expect(await dayRow("2026-11-29")).toMatchObject({ status: "late", lateMinutes: 40 });
      expect(await dayRow("2026-11-28")).toMatchObject({ status: "absent" });
      expect(await dayRow("2026-11-27")).toMatchObject({ status: "off" });
      const res = (await call("GET", "/api/attendance/day?date=2026-11-30")).json();
      expect(res.counts).toMatchObject({ present: 1 });
      // Days before someone joined are left out.
      expect((await call("GET", "/api/attendance/day?date=2025-12-01")).json().rows.find((r: { employee: { id: number } }) => r.employee.id === empId)).toBeUndefined();
    });

    it("applies holidays and roster changes", async () => {
      expect((await call("POST", "/api/holidays", { from: "2026-11-25", to: "2026-11-26", name: "Test holiday" })).json()).toEqual({ added: 2, skipped: 0 });
      expect((await call("POST", "/api/holidays", { from: "2026-11-26", name: "Again" })).json()).toEqual({ added: 0, skipped: 1 });
      expect(await dayRow("2026-11-26")).toMatchObject({ status: "holiday", holidayName: "Test holiday" });
      const [general] = (await call("GET", "/api/shifts")).json();
      await call("PUT", "/api/roster", { entries: [{ employeeId: empId, date: "2026-11-27", shiftId: general.id }, { employeeId: empId, date: "2026-11-28", shiftId: null }] });
      expect(await dayRow("2026-11-27")).toMatchObject({ status: "absent", rostered: true });
      expect(await dayRow("2026-11-28")).toMatchObject({ status: "off", rostered: true });
      await call("PUT", "/api/roster", { entries: [{ employeeId: empId, date: "2026-11-27", shiftId: "regular" }, { employeeId: empId, date: "2026-11-28", shiftId: "regular" }] });
      expect(await dayRow("2026-11-27")).toMatchObject({ status: "off", rostered: false });
      expect((await call("POST", "/api/holidays/national", { year: 2026 })).json()).toEqual({ added: 6, skipped: 0 });
      expect((await call("GET", "/api/holidays?year=2026")).json()).toHaveLength(8);
    });

    it("adds and updates employees in bulk, all or nothing", async () => {
      const rows = [
        { code: "EMP-300", nameEn: "Bulk One", department: "Production", designation: "Operator", joinedOn: "2026-06-01", deviceUserId: "5300" },
        { code: "emp-100", department: "Production" },
        { code: "EMP-301", nameEn: "" },
      ];
      const dry = (await call("POST", "/api/employees/bulk", { rows, dryRun: true })).json();
      expect(dry).toMatchObject({ created: 1, updated: 1, saved: false, newDepartments: ["Production"], newDesignations: ["Operator"] });
      expect(dry.problems).toEqual([{ row: 3, message: expect.stringContaining("nameEn") }]);
      // A problem anywhere: nothing saved.
      expect((await call("POST", "/api/employees/bulk", { rows })).json()).toMatchObject({ saved: false });
      expect((await call("GET", "/api/employees?search=Bulk")).json()).toHaveLength(0);
      const ok = (await call("POST", "/api/employees/bulk", { rows: rows.slice(0, 2) })).json();
      expect(ok).toMatchObject({ saved: true, created: 1, updated: 1 });
      const karim = (await call("GET", `/api/employees/${empId}`)).json();
      expect(karim).toMatchObject({ department: "Production", nameEn: "Karim Mia" });
      const dup = (await call("POST", "/api/employees/bulk", { rows: [{ code: "EMP-302", nameEn: "Dup", deviceUserId: "5300" }], dryRun: true })).json();
      expect(dup.problems[0].message).toContain("already belongs to EMP-300");
    });

    it("fills the roster with a repeating pattern", async () => {
      const [general] = (await call("GET", "/api/shifts")).json();
      const res = await call("POST", "/api/roster/rotation", {
        employeeIds: [empId],
        from: "2027-01-03",
        to: "2027-01-11",
        steps: [
          { shiftId: general.id, days: 2 },
          { shiftId: null, days: 1 },
        ],
      });
      expect(res.json()).toEqual({ filled: 9, cycleDays: 3 });
      expect(await dayRow("2027-01-03")).toMatchObject({ kind: "work", rostered: true });
      expect(await dayRow("2027-01-05")).toMatchObject({ kind: "weekly_off", rostered: true });
      // Friday 8 January is worked: the pattern beats the weekly day off.
      expect(await dayRow("2027-01-07")).toMatchObject({ kind: "work" });
      expect((await call("POST", "/api/roster/clear", { employeeIds: [empId], from: "2027-01-01", to: "2027-01-31" })).json()).toEqual({ removed: 9 });
      expect(await dayRow("2027-01-05")).toMatchObject({ kind: "work", rostered: false });
    });

    it("changes shifts from a date on, keeping earlier days as they were", async () => {
      const late = (await call("POST", "/api/shifts", { name: "Late", startTime: "10:00", endTime: "19:00", graceMinutes: 0, earlyLeaveGraceMinutes: 0, halfDayMinutes: null, checkInOpensMinutes: 240, overtime: false, overtimeMinimumMinutes: 30, overtimeRoundingMinutes: 0, weeklyOffDays: [5, 6] })).json();
      expect((await call("POST", `/api/employees/${empId}/shifts`, { shiftId: late.id, from: "2026-11-30" })).statusCode).toBe(200);
      expect(await dayRow("2026-11-29")).toMatchObject({ status: "late", shiftName: "General" });
      expect(await dayRow("2026-11-30")).toMatchObject({ status: "present", shiftName: "Late", earlyLeave: true });
      const shifts = (await call("GET", `/api/employees/${empId}/shifts`)).json();
      expect(shifts.current).toMatchObject({ name: "Late", from: "2026-11-30" });
      // In use, so it cannot be deleted; the default can never be deleted.
      expect((await call("DELETE", `/api/shifts/${late.id}`)).statusCode).toBe(409);
      const general = (await call("GET", "/api/shifts")).json().find((s: { isDefault: boolean }) => s.isDefault);
      expect((await call("DELETE", `/api/shifts/${general.id}`)).statusCode).toBe(400);
      expect((await call("PATCH", `/api/shifts/${general.id}`, { isDefault: false })).statusCode).toBe(400);
      // Making another shift the default moves the flag.
      await call("PATCH", `/api/shifts/${late.id}`, { isDefault: true });
      expect((await call("GET", "/api/shifts")).json().filter((s: { isDefault: boolean }) => s.isDefault).map((s: { name: string }) => s.name)).toEqual(["Late"]);
      await call("PATCH", `/api/shifts/${general.id}`, { isDefault: true });
      // Bulk assignment.
      expect((await call("POST", `/api/shifts/${general.id}/assign`, { from: "2026-12-01", employeeIds: [empId] })).json()).toEqual({ assigned: 1 });
    });

    it("changes a shift's rules from a date, keeping earlier days as they were", async () => {
      const general = (await call("GET", "/api/shifts")).json().find((s: { isDefault: boolean }) => s.isDefault);
      const startOf = async (date: string) => (await dayRow(date)).expectedIn;
      const dhaka = (s: string) => new Date(`${s.replace(" ", "T")}:00+06:00`).toISOString();
      const history = async () => (await call("GET", `/api/shifts/${general.id}/history`)).json() as { until: string; rules: { startTime: string } }[];

      // From 29 November the shift starts at 09:30, so the 09:40 arrival is within the grace time.
      expect((await call("PATCH", `/api/shifts/${general.id}`, { startTime: "09:30", applyFrom: "2026-11-29" })).statusCode).toBe(200);
      expect(await dayRow("2026-11-29")).toMatchObject({ status: "present", late: false });
      expect(await startOf("2026-11-28")).toBe(dhaka("2026-11-28 09:00"));
      expect(await history()).toEqual([expect.objectContaining({ until: "2026-11-29", rules: expect.objectContaining({ startTime: "09:00" }) })]);

      // An earlier date replaces the later change; days before it still keep 09:00.
      await call("PATCH", `/api/shifts/${general.id}`, { startTime: "09:45", applyFrom: "2026-11-01" });
      expect(await startOf("2026-11-28")).toBe(dhaka("2026-11-28 09:45"));
      expect(await startOf("2026-10-31")).toBe(dhaka("2026-10-31 09:00"));
      expect((await history()).map((h) => h.until)).toEqual(["2026-11-01"]);

      // A later date keeps both versions.
      await call("PATCH", `/api/shifts/${general.id}`, { startTime: "08:30", applyFrom: "2026-11-21" });
      expect(await startOf("2026-11-19")).toBe(dhaka("2026-11-19 09:45"));
      expect(await startOf("2026-11-21")).toBe(dhaka("2026-11-21 08:30"));
      expect((await history()).map((h) => h.until)).toEqual(["2026-11-21", "2026-11-01"]);

      // Renaming is not a rule change.
      await call("PATCH", `/api/shifts/${general.id}`, { name: "Office" });
      expect(await history()).toHaveLength(2);
      expect((await dayRow("2026-10-31")).shiftName).toBe("Office");

      // Fixing a mistake rewrites every day.
      await call("PATCH", `/api/shifts/${general.id}`, { name: "General", startTime: "09:00", applyFrom: "all" });
      expect(await history()).toEqual([]);
      expect(await dayRow("2026-11-29")).toMatchObject({ status: "late", lateMinutes: 40 });
      expect(await startOf("2026-10-31")).toBe(dhaka("2026-10-31 09:00"));
    });

    it("counts a hand-added punch from HR only after approval", async () => {
      const team = await call("POST", "/api/team", { name: "Second HR", email: "hr2@example.com", role: "hr" });
      const temp = team.json().temporaryPassword;
      hrCookie = sessionCookie(await call("POST", "/api/auth/login", { email: "hr2@example.com", password: temp }, ""));
      await call("POST", "/api/auth/password", { current: temp, next: "another long password" }, hrCookie);

      const req = await call("POST", "/api/corrections", { employeeId: empId, date: "2026-11-28", time: "09:05", reason: "Device was off" }, hrCookie);
      expect(req.json()).toMatchObject({ status: "pending" });
      expect(await dayRow("2026-11-28")).toMatchObject({ status: "absent" });
      expect((await call("POST", `/api/corrections/${req.json().id}/decision`, { approve: true }, hrCookie)).statusCode).toBe(403);
      expect((await call("POST", `/api/corrections/${req.json().id}/decision`, { approve: true })).json()).toMatchObject({ status: "approved" });
      expect((await call("POST", `/api/corrections/${req.json().id}/decision`, { approve: false })).statusCode).toBe(409);
      expect(await dayRow("2026-11-28")).toMatchObject({ status: "present", manual: true, missedPunch: true });

      // An owner's own entry counts at once. Future times are refused.
      expect((await call("POST", "/api/corrections", { employeeId: empId, date: "2026-11-28", time: "18:00", reason: "Left with the manager" })).json()).toMatchObject({ status: "approved" });
      expect(await dayRow("2026-11-28")).toMatchObject({ missedPunch: false, workedMinutes: 535 });
      expect((await call("POST", "/api/corrections", { employeeId: empId, date: "2099-01-01", time: "09:00", reason: "Future" })).statusCode).toBe(400);
      // HR cannot remove an approved entry.
      expect((await call("DELETE", `/api/corrections/${req.json().id}`, undefined, hrCookie)).statusCode).toBe(403);
    });

    it("summarises a month and gives a job card", async () => {
      const month = (await call("GET", "/api/attendance/month?month=2026-11")).json();
      const row = month.rows.find((r: { employee: { id: number } }) => r.employee.id === empId);
      expect(row.totals).toMatchObject({ present: 3, late: 1, holiday: 2 });
      const card = (await call("GET", `/api/attendance/employees/${empId}?month=2026-11`)).json();
      expect(card.days).toHaveLength(30);
      expect(card.employee).toMatchObject({ code: "EMP-100", nameEn: "Karim Mia" });
      expect(card.totals.present).toBe(3);
      expect((await call("GET", `/api/attendance/employees/${empId}?month=2025-11`)).json()).toMatchObject({ code: "not_employed" });
    });

    it("shows the roster for a week", async () => {
      const roster = (await call("GET", "/api/roster?from=2026-11-28&to=2026-12-04")).json();
      expect(roster.dates).toHaveLength(7);
      const me = roster.employees.find((e: { id: number }) => e.id === empId);
      expect(me.days.map((d: { shiftName: string }) => d.shiftName)).toEqual(["General", "General", "Late", "General", "General", "General", "General"]);
    });

    describe("leave", () => {
      const balanceOf = async (code: string, year = 2026) => {
        const res = (await call("GET", `/api/leave/balances?year=${year}&employeeId=${empId}`)).json();
        const type = res.types.find((t: { code: string }) => t.code === code);
        return res.rows[0].balances.find((b: { leaveTypeId: number }) => b.leaveTypeId === type.id);
      };
      let types: { id: number; code: string }[] = [];
      const typeId = (code: string) => types.find((t) => t.code === code)!.id;

      it("starts with leave types from the Labour Act", async () => {
        types = (await call("GET", "/api/leave/types")).json();
        expect(types.map((t) => t.code)).toEqual(["CL", "SL", "EL", "ML", "LWP"]);
        expect(await balanceOf("CL")).toMatchObject({ entitlement: 10, used: 0, available: 10 });
        expect(await balanceOf("SL")).toMatchObject({ entitlement: 14, available: 10 + 4 });
      });

      it("records leave, which shows on attendance and comes off the balance", async () => {
        const preview = (await call("POST", "/api/leave/preview", { employeeId: empId, leaveTypeId: typeId("CL"), from: "2026-12-01", to: "2026-12-04" })).json();
        // Friday 4 December is a day off, so three days.
        expect(preview).toMatchObject({ days: 3, problems: [] });
        const res = await call("POST", "/api/leave/requests", { employeeId: empId, leaveTypeId: typeId("CL"), from: "2026-12-01", to: "2026-12-04", reason: "Family" });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ status: "approved", days: 3, typeCode: "CL" });
        expect(await dayRow("2026-12-01")).toMatchObject({ status: "leave", leave: { code: "CL", paid: true } });
        expect(await balanceOf("CL")).toMatchObject({ used: 3, available: 7 });
      });

      it("refuses leave over the balance, overlapping leave and leave someone is not eligible for", async () => {
        const tooMuch = await call("POST", "/api/leave/requests", { employeeId: empId, leaveTypeId: typeId("CL"), from: "2026-12-06", to: "2026-12-15" });
        expect(tooMuch.statusCode).toBe(400);
        expect(tooMuch.json().error).toContain("Only 7 days of Casual leave left");
        const overlap = await call("POST", "/api/leave/requests", { employeeId: empId, leaveTypeId: typeId("SL"), from: "2026-12-03" });
        expect(overlap.json().error).toContain("overlaps");
        const maternity = await call("POST", "/api/leave/preview", { employeeId: empId, leaveTypeId: typeId("ML"), from: "2026-12-06", to: "2026-12-10" });
        expect(maternity.json().problems[0]).toContain("Set this person's gender");
        const earned = await call("POST", "/api/leave/preview", { employeeId: empId, leaveTypeId: typeId("EL"), from: "2026-12-06" });
        expect(earned.json().problems[0]).toContain("can be taken from 2027-01-01");
        const half = await call("POST", "/api/leave/preview", { employeeId: empId, leaveTypeId: typeId("SL"), from: "2026-12-06", halfDay: "first" });
        expect(half.json()).toMatchObject({ days: 0.5, problems: [] });
      });

      it("adds opening balances and gives days back when leave is cancelled", async () => {
        expect((await call("POST", "/api/leave/adjustments", { employeeId: empId, leaveTypeId: typeId("CL"), year: 2026, days: 2, note: "Opening balance" })).statusCode).toBe(200);
        expect(await balanceOf("CL")).toMatchObject({ adjustments: 2, entitlement: 12, available: 9 });
        const [request] = (await call("GET", `/api/leave/requests?employeeId=${empId}`)).json();
        expect((await call("POST", `/api/leave/requests/${request.id}/cancel`, {})).json()).toMatchObject({ status: "cancelled" });
        expect(await balanceOf("CL")).toMatchObject({ used: 0, available: 12 });
        expect((await dayRow("2026-12-01")).status).not.toBe("leave");
        // Already cancelled.
        expect((await call("POST", `/api/leave/requests/${request.id}/cancel`, {})).statusCode).toBe(409);
      });

    describe("payroll", () => {
      type Slip = { id: number; employeeId: number; net: number; earnings: number; deductions: number; data: { lines: { key: string; amount: number }[]; warnings: string[] } };
      const slipOf = async (runId: number) => ((await call("GET", `/api/payroll/runs/${runId}`)).json().payslips as Slip[]).find((p) => p.employeeId === empId)!;
      const lineOf = (slip: Slip, key: string) => slip.data.lines.find((l) => l.key === key)?.amount;
      let november = 0;

      it("keeps payroll from HR unless the company allows it", async () => {
        expect((await call("GET", "/api/payroll/runs", undefined, hrCookie)).statusCode).toBe(403);
        await call("PATCH", "/api/payroll/settings", { hrCanSeePayroll: true });
        expect((await call("GET", "/api/payroll/runs", undefined, hrCookie)).statusCode).toBe(200);
        expect((await call("PATCH", "/api/payroll/settings", { roundTo: 10 }, hrCookie)).statusCode).toBe(403);
        await call("PATCH", "/api/payroll/settings", { hrCanSeePayroll: false });
      });

      it("works out a month from salary, attendance, loans and bonuses", async () => {
        const comps = (await call("GET", "/api/payroll/components")).json() as { id: number; code: string }[];
        const comp = (code: string) => comps.find((c) => c.code === code)!.id;
        expect(comps.map((c) => c.code)).toEqual(["BASIC", "HRA", "MED", "CONV", "FOOD", "TAX"]);
        expect((await call("POST", `/api/employees/${empId}/salary`, { effectiveFrom: "2026-01-01", lines: [{ componentId: comp("HRA"), amount: 10000 }] })).statusCode).toBe(400);
        const salary = await call("POST", `/api/employees/${empId}/salary`, {
          effectiveFrom: "2026-01-01",
          lines: [
            { componentId: comp("BASIC"), amount: 21000 },
            { componentId: comp("HRA"), amount: 10500 },
            { componentId: comp("TAX"), amount: 300 },
          ],
        });
        expect(salary.json()).toMatchObject({ gross: 31500 });
        await call("POST", "/api/payroll/loans", { employeeId: empId, kind: "advance", amount: 5000, instalment: 2000, givenOn: "2026-11-05", startMonth: "2026-11" });

        const run = await call("POST", "/api/payroll/runs", { month: "2026-11" });
        expect(run.statusCode).toBe(200);
        november = run.json().id;
        expect((await call("POST", "/api/payroll/runs", { month: "2026-11" })).statusCode).toBe(409);
        let slip = await slipOf(november);
        expect(lineOf(slip, "BASIC")).toBe(21000);
        expect(lineOf(slip, "TAX")).toBe(300);
        expect(lineOf(slip, "loan:1")).toBe(2000);
        // Most of November has no punches for this person: absence comes off at basic / 30 a day.
        const absent = lineOf(slip, "absence")!;
        expect(absent % 700).toBe(0);
        expect(slip.net).toBe(31500 - 300 - 2000 - absent);

        expect((await call("POST", `/api/payroll/runs/${november}/extras`, { everyone: true, name: "Eid bonus", kind: "earning", percent: 50, percentOf: "basic" })).json()).toMatchObject({ added: expect.any(Number) });
        slip = await slipOf(november);
        expect(slip.data.lines.find((l) => l.key.startsWith("extra:"))?.amount).toBe(10500);
      });

      it("locks a final month and carries loan balances forward", async () => {
        expect((await call("POST", `/api/payroll/runs/${november}/finalize`, {}, hrCookie)).statusCode).toBe(403);
        expect((await call("POST", `/api/payroll/runs/${november}/finalize`)).statusCode).toBe(200);
        expect((await call("POST", `/api/payroll/runs/${november}/recalculate`)).statusCode).toBe(409);
        const [loan] = (await call("GET", `/api/payroll/loans?employeeId=${empId}`)).json();
        expect(loan).toMatchObject({ repaid: 2000, remaining: 3000 });
        expect((await call("DELETE", `/api/payroll/loans/${loan.id}`)).statusCode).toBe(409);

        const december = (await call("POST", "/api/payroll/runs", { month: "2026-12" })).json().id;
        expect(lineOf(await slipOf(december), "loan:1")).toBe(2000);
        // Reopening an earlier month is fine while later months are drafts.
        expect((await call("POST", `/api/payroll/runs/${november}/reopen`)).statusCode).toBe(200);
        expect((await call("DELETE", `/api/payroll/runs/${december}`)).statusCode).toBe(200);
        expect((await call("DELETE", `/api/payroll/runs/${november}`)).statusCode).toBe(200);
      });
    });

      it("lets only owners and admins change leave types", async () => {
        expect((await call("PATCH", `/api/leave/types/${typeId("CL")}`, { daysPerYear: 12 }, hrCookie)).statusCode).toBe(403);
        expect((await call("PATCH", `/api/leave/types/${typeId("CL")}`, { daysPerYear: 12 })).json()).toMatchObject({ daysPerYear: 12 });
        expect(await balanceOf("CL")).toMatchObject({ entitlement: 14 });
        await call("PATCH", `/api/leave/types/${typeId("CL")}`, { daysPerYear: 10 });
        expect((await call("DELETE", `/api/leave/types/${typeId("CL")}`)).statusCode).toBe(409);
      });
    });

    describe("employee portal", () => {
      const outbox: { channel: string; to: string; subject: string; text: string }[] = [];
      let karimCookie = "";
      let bossCookie = "";
      let bossId = 0;
      const signIn = async (login: string, password: string) => {
        const res = await call("POST", "/api/auth/login", { email: login, password }, "");
        expect(res.statusCode).toBe(200);
        return sessionCookie(res);
      };
      const firstSignIn = async (login: string, temporary: string) => {
        const cookie = await signIn(login, temporary);
        expect((await call("POST", "/api/auth/password", { current: temporary, next: "a long new password 1" }, cookie)).statusCode).toBe(200);
        return cookie;
      };

      beforeAll(async () => {
        transport.send = async (m) => {
          outbox.push(m);
        };
        await call("PATCH", "/api/notifications/settings", {
          emailEnabled: true,
          smtpHost: "smtp.example.com",
          fromAddress: "hr@example.com",
          smsEnabled: true,
          smsUrl: "https://sms.example.com/send?key=SECRET&to={to}&msg={message}",
        });
      });
      afterAll(() => {
        transport.send = null;
      });

      it("keeps secrets out of the settings it shows", async () => {
        const settings = (await call("GET", "/api/notifications/settings")).json();
        expect(settings).toMatchObject({ hasSmsUrl: true, smsUrlReadable: true, smsHost: "sms.example.com" });
        expect(JSON.stringify(settings)).not.toContain("SECRET");
        expect((await call("PATCH", "/api/notifications/settings", { smsUrl: "https://x.example.com/no-placeholders" })).statusCode).toBe(400);
      });

      it("gives an employee without email a portal account they sign in to with their number", async () => {
        const res = await call("POST", `/api/employees/${empId}/account`, {});
        expect(res.json()).toMatchObject({ loginWith: "EMP-100", temporaryPassword: expect.any(String) });
        karimCookie = await firstSignIn("emp-100", res.json().temporaryPassword);
        const me = (await call("GET", "/api/me", undefined, karimCookie)).json();
        expect(me).toMatchObject({ nameEn: "Karim Mia", code: "EMP-100", teamSize: 0 });
        expect((await call("GET", "/api/auth/status", undefined, karimCookie)).json().user).toMatchObject({ role: "employee", email: null, employeeId: empId });
        // Staff pages are closed to employees.
        expect((await call("GET", "/api/employees", undefined, karimCookie)).statusCode).toBe(403);
        expect((await call("GET", "/api/payroll/runs", undefined, karimCookie)).statusCode).toBe(403);
        expect((await call("GET", "/api/events", undefined, karimCookie)).statusCode).toBe(403);
        // And the portal is closed to staff.
        expect((await call("GET", "/api/me")).statusCode).toBe(403);
        // A second account for the same person is refused.
        expect((await call("POST", `/api/employees/${empId}/account`, {})).statusCode).toBe(409);
      });

      it("lets an employee see their month and ask for leave, and tells them the decision", async () => {
        const month = (await call("GET", "/api/me/attendance?month=2026-11", undefined, karimCookie)).json();
        expect(month.days).toHaveLength(30);
        const leave = (await call("GET", "/api/me/leave?year=2026", undefined, karimCookie)).json();
        const sl = leave.types.find((t: { code: string }) => t.code === "SL");
        // Maternity leave is not offered to someone whose gender is not set.
        expect(leave.types.map((t: { code: string }) => t.code)).not.toContain("ML");
        const asked = await call("POST", "/api/me/leave", { leaveTypeId: sl.id, from: "2026-12-21", reason: "Dentist" }, karimCookie);
        expect(asked.json()).toMatchObject({ status: "pending", needsManager: false, days: 1 });
        await call("PATCH", `/api/employees/${empId}`, { phone: "01711-000000" });
        await call("POST", `/api/leave/requests/${asked.json().id}/decision`, { approve: true });
        await waitFor(async () => outbox.some((m) => m.channel === "sms"));
        expect(outbox.find((m) => m.channel === "sms")).toMatchObject({ to: "8801711000000", text: expect.stringContaining("was approved") });
        // Only waiting requests can be withdrawn by the employee.
        expect((await call("POST", `/api/me/leave/${asked.json().id}/cancel`, {}, karimCookie)).statusCode).toBe(409);
      });

      it("lets an employee punch from the portal, waiting for approval unless the company counts it at once", async () => {
        expect((await call("GET", "/api/me", undefined, karimCookie)).json().portalPunch).toBe("approval");
        const first = await call("POST", "/api/me/punch", { latitude: 23.78, longitude: 90.41, accuracy: 25.4 }, karimCookie);
        expect(first.json()).toMatchObject({ status: "pending" });
        // A second tap within two minutes is the same punch.
        expect((await call("POST", "/api/me/punch", {}, karimCookie)).statusCode).toBe(409);
        const month = (await call("GET", `/api/me/attendance?month=${first.json().at.slice(0, 7)}`, undefined, karimCookie)).json();
        expect(month.pending).toEqual([expect.objectContaining({ id: first.json().id, source: "portal" })]);
        // Staff see where it came from, and approve it like a hand-added punch.
        const list = (await call("GET", "/api/corrections?status=pending")).json();
        expect(list.find((c: { id: number }) => c.id === first.json().id)).toMatchObject({ source: "portal", latitude: 23.78, longitude: 90.41, accuracyMeters: 25, reason: "Punched from the portal" });
        // Staff cannot use the employee's punch button.
        expect((await call("POST", "/api/me/punch", {})).statusCode).toBe(403);
        await call("POST", `/api/corrections/${first.json().id}/decision`, { approve: false });

        await call("PATCH", "/api/org/company", { portalPunch: "auto" });
        const auto = await call("POST", "/api/me/punch", {}, karimCookie);
        expect(auto.json()).toMatchObject({ status: "approved" });
        const day = (await call("GET", `/api/attendance/day?date=${auto.json().at.slice(0, 10)}`)).json();
        await call("DELETE", `/api/corrections/${auto.json().id}`);

        await call("PATCH", "/api/org/company", { portalPunch: "off" });
        expect((await call("POST", "/api/me/punch", {}, karimCookie)).statusCode).toBe(403);
        await call("PATCH", "/api/org/company", { portalPunch: "approval" });
        expect(day.rows.length).toBeGreaterThan(0);
      });

      it("sends leave to the line manager first, then HR", async () => {
        bossId = (await call("POST", "/api/employees", { code: "EMP-200", nameEn: "Boss Rahman", email: "boss@example.com", joinedOn: "2020-01-01" })).json().id;
        const account = (await call("POST", `/api/employees/${bossId}/account`, {})).json();
        expect(account.loginWith).toBe("boss@example.com");
        bossCookie = await firstSignIn("boss@example.com", account.temporaryPassword);
        await call("PATCH", `/api/employees/${empId}`, { managerId: bossId });
        expect((await call("PATCH", `/api/employees/${bossId}`, { managerId: empId })).statusCode).toBe(400);

        const types = (await call("GET", "/api/me/leave", undefined, karimCookie)).json().types;
        const cl = types.find((t: { code: string }) => t.code === "CL");
        const asked = (await call("POST", "/api/me/leave", { leaveTypeId: cl.id, from: "2026-12-22", to: "2026-12-23" }, karimCookie)).json();
        expect(asked).toMatchObject({ needsManager: true, status: "pending" });
        await waitFor(async () => outbox.some((m) => m.to === "boss@example.com"));

        const team = (await call("GET", "/api/me/team", undefined, bossCookie)).json();
        expect(team.rows.map((r: { employee: { id: number } }) => r.employee.id)).toEqual([empId]);
        expect(team.waiting.map((r: { id: number }) => r.id)).toEqual([asked.id]);
        // Someone else's manager cannot decide it.
        expect((await call("POST", `/api/me/team/leave/${asked.id}/decision`, { approve: true }, karimCookie)).statusCode).toBe(404);
        const ok = (await call("POST", `/api/me/team/leave/${asked.id}/decision`, { approve: true }, bossCookie)).json();
        expect(ok).toMatchObject({ status: "pending", managerByName: "Boss Rahman" });
        expect((await call("POST", `/api/me/team/leave/${asked.id}/decision`, { approve: true }, bossCookie)).statusCode).toBe(409);
        expect((await call("POST", `/api/leave/requests/${asked.id}/decision`, { approve: true })).json()).toMatchObject({ status: "approved" });
      });

      it("shows payslips only once the month is final", async () => {
        const run = (await call("POST", "/api/payroll/runs", { month: "2026-11" })).json();
        expect((await call("GET", "/api/me/payslips", undefined, karimCookie)).json()).toEqual([]);
        await call("POST", `/api/payroll/runs/${run.id}/finalize`);
        const [slip] = (await call("GET", "/api/me/payslips", undefined, karimCookie)).json();
        expect(slip).toMatchObject({ month: "2026-11" });
        expect((await call("GET", `/api/me/payslips/${slip.id}`, undefined, karimCookie)).json()).toMatchObject({ month: "2026-11", status: "final" });
        // Not someone else's.
        expect((await call("GET", `/api/me/payslips/${slip.id}`, undefined, bossCookie)).statusCode).toBe(404);
      });

      it("sends a daily summary and not-in-yet alerts once", async () => {
        await call("PATCH", "/api/notifications/settings", { digestTime: "10:00", absentAlertMinutes: 60 });
        const before = outbox.length;
        // Tuesday 22 December 2026, 11:00 in Dhaka: Boss Rahman has no punch.
        const at = new Date("2026-12-22T05:00:00Z");
        await runScheduledAlerts({ db, logger: pino({ level: "silent" }), adminToken: SETUP_KEY }, at);
        await runScheduledAlerts({ db, logger: pino({ level: "silent" }), adminToken: SETUP_KEY }, at);
        const sent = outbox.slice(before);
        expect(sent.filter((m) => m.subject.startsWith("Attendance today")).length).toBeGreaterThan(0);
        expect(sent.filter((m) => m.to === "boss@example.com" && m.subject === "You have not punched in today")).toHaveLength(1);
        // Karim is on leave that day: no alert.
        expect(sent.some((m) => m.to === "8801711000000" && m.subject === "You have not punched in today")).toBe(false);
      });
    });

    describe("two-step sign-in", () => {
      it("asks for an authenticator code after the password", async () => {
        const setup = (await call("POST", "/api/auth/2fa/setup", {})).json();
        expect(setup.qr).toContain("<svg");
        expect(setup.uri).toMatch(/^otpauth:\/\/totp\//);
        expect((await call("POST", "/api/auth/2fa/enable", { code: "000000" })).statusCode).toBe(400);
        const step = currentStep();
        expect((await call("POST", "/api/auth/2fa/enable", { code: codeAt(setup.secret, step) })).statusCode).toBe(200);
        expect((await call("GET", "/api/auth/status")).json().user.twoFactor).toBe(true);

        const first = (await call("POST", "/api/auth/login", { email: "owner@example.com", password: OWNER.password }, "")).json();
        expect(first).toMatchObject({ twoFactor: true, ticket: expect.any(String) });
        expect(first.user).toBeUndefined();
        // The code used to turn it on cannot be used again.
        expect((await call("POST", "/api/auth/login/code", { ticket: first.ticket, code: codeAt(setup.secret, step) }, "")).statusCode).toBe(401);
        const next = await call("POST", "/api/auth/login/code", { ticket: first.ticket, code: codeAt(setup.secret, step + 1) }, "");
        expect(next.statusCode).toBe(200);
        ownerCookie = sessionCookie(next);

        // Wrong codes lock the account like wrong passwords, even with the right password each time.
        for (let round = 0; round < 2; round++) {
          const { ticket } = (await call("POST", "/api/auth/login", { email: "owner@example.com", password: OWNER.password }, "")).json();
          for (let i = 0; i < 5; i++) await call("POST", "/api/auth/login/code", { ticket, code: "000000" }, "");
        }
        expect((await call("POST", "/api/auth/login", { email: "owner@example.com", password: OWNER.password }, "")).statusCode).toBe(429);

        // Requiring it for staff: HR without two-step sign-in is stopped until they set it up.
        expect((await call("PATCH", "/api/org/company", { requireStaffTwoFactor: true })).statusCode).toBe(200);
        const blocked = await call("GET", "/api/employees", undefined, hrCookie);
        expect(blocked.statusCode).toBe(403);
        expect(blocked.json().code).toBe("two_factor_required");
        expect((await call("GET", "/api/auth/status", undefined, hrCookie)).json().twoFactorRequired).toBe(true);
        expect((await call("POST", "/api/auth/2fa/setup", {}, hrCookie)).statusCode).toBe(200);
        await call("PATCH", "/api/org/company", { requireStaffTwoFactor: false });
        expect((await call("GET", "/api/employees", undefined, hrCookie)).statusCode).toBe(200);

        expect((await call("POST", "/api/auth/2fa/disable", { password: "wrong" })).statusCode).toBe(400);
        expect((await call("POST", "/api/auth/2fa/disable", { password: OWNER.password })).statusCode).toBe(200);
      });
    });
  });

  describe("integrations: API keys, REST, webhooks and MCP", () => {
    let key = "";
    let keyId = 0;
    let receiver: Server;
    let receiverUrl = "";
    let answer = 200;
    const received: { headers: IncomingHttpHeaders; body: string }[] = [];
    /** Staff routes as the service key. */
    const admin = (method: string, url: string, body?: unknown) =>
      app.inject({ method: method as "GET", url, payload: body as object, headers: { authorization: `Bearer ${SETUP_KEY}` } });
    const v1 = (method: string, url: string, body?: unknown, token = key) =>
      app.inject({ method: method as "GET", url, payload: body as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
    const mcp = (message: unknown, headers: Record<string, string> = {}) =>
      app.inject({ method: "POST", url: "/mcp", payload: message as object, headers: { authorization: `Bearer ${key}`, accept: "application/json, text/event-stream", ...headers } });

    beforeAll(async () => {
      receiver = createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          received.push({ headers: req.headers, body });
          res.statusCode = answer;
          res.end(answer === 200 ? "thanks" : "broken");
        });
      });
      await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
      receiverUrl = `http://127.0.0.1:${(receiver.address() as { port: number }).port}/hook`;
    });
    afterAll(() => new Promise<void>((r) => receiver.close(() => r())));

    it("makes a key that is shown once and stored only as a hash", async () => {
      const res = await admin("POST", "/api/integrations/keys", { name: "ERP", scopes: ["employees:read", "employees:write", "attendance:read", "leave:read", "leave:write"] });
      expect(res.statusCode).toBe(200);
      key = res.json().key;
      keyId = res.json().id;
      expect(key).toMatch(/^otk_[A-Za-z0-9_-]{43}$/);
      const [listed] = (await admin("GET", "/api/integrations/keys")).json();
      expect(listed).toMatchObject({ name: "ERP", prefix: key.slice(0, 12), revokedAt: null });
      expect(JSON.stringify(listed)).not.toContain(key);
      expect((await admin("POST", "/api/integrations/keys", { name: "x", scopes: ["everything"] })).statusCode).toBe(400);
    });

    it("needs a valid key, and keeps to its permissions", async () => {
      expect((await v1("GET", "/api/v1", undefined, "")).json()).toMatchObject({ code: "no_key" });
      expect((await v1("GET", "/api/v1", undefined, "otk_nope")).statusCode).toBe(401);
      const info = await v1("GET", "/api/v1");
      expect(info.json()).toMatchObject({ api_version: "v1", key: { name: "API key: ERP", scopes: expect.arrayContaining(["leave:write"]) } });
      expect(info.headers["x-ratelimit-limit"]).toBe("600");
      expect((await v1("GET", "/api/v1/payroll/runs")).json()).toMatchObject({ code: "missing_scope" });
      expect((await v1("GET", "/api/v1/devices")).statusCode).toBe(403);
      // An integration key is not a staff sign-in.
      expect((await v1("GET", "/api/employees")).statusCode).toBe(401);
      const spec = (await v1("GET", "/api/v1/openapi.json", undefined, "")).json();
      expect(spec.openapi).toBe("3.1.0");
      expect(spec.paths["/api/v1/employees/{id}"].patch.operationId).toBe("update_employee");
      expect(Object.keys(spec.webhooks)).toContain("punch.created");
    });

    it("sends signed webhooks the Standard Webhooks way", async () => {
      const made = await admin("POST", "/api/integrations/webhooks", { name: "ERP", url: receiverUrl, events: ["employee.created", "employee.updated", "leave.requested", "leave.approved"] });
      expect(made.statusCode).toBe(200);
      const { id: hookId, secret } = made.json();
      expect(secret).toMatch(/^whsec_/);
      expect((await admin("POST", "/api/integrations/webhooks", { name: "x", url: "http://localhost:1/x", events: ["*"] })).statusCode).toBe(200); // tests allow loopback
      expect((await admin("POST", "/api/integrations/webhooks", { name: "x", url: "ftp://example.com", events: ["*"] })).statusCode).toBe(400);
      const others = (await admin("GET", "/api/integrations/webhooks")).json().filter((w: { id: number }) => w.id !== hookId);
      for (const w of others) await admin("DELETE", `/api/integrations/webhooks/${w.id}`);

      const created = await v1("POST", "/api/v1/employees", { code: "API-001", name: "Nasima Akter", name_bn: "নাসিমা আক্তার", department: "Engineering", device_user_id: "0901" });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({ code: "API-001", device_user_id: "901", department: { name: "Engineering" } });
      expect(created.json().payment).toBeUndefined();
      await new Promise((r) => setTimeout(r, 100));
      await integrations.runDue();
      const hit = received.find((r) => r.body.includes("API-001"))!;
      expect(hit).toBeTruthy();
      const body = JSON.parse(hit.body);
      expect(body).toMatchObject({ type: "employee.created", data: { code: "API-001", name: "Nasima Akter" } });
      expect(hit.headers["webhook-id"]).toBe(body.id);
      const ts = Number(hit.headers["webhook-timestamp"]);
      expect(Math.abs(ts - Date.now() / 1000)).toBeLessThan(60);
      expect(hit.headers["webhook-signature"]).toBe(signWebhook(secret, body.id, ts, hit.body));

      // The test button, and a receiver that fails: tried again later.
      expect((await admin("POST", `/api/integrations/webhooks/${hookId}/test`)).json()).toMatchObject({ status: "delivered", responseStatus: 200 });
      answer = 500;
      await v1("PUT", "/api/v1/employees/by-code/API-001", { phone: "01711000000" });
      await new Promise((r) => setTimeout(r, 100));
      await integrations.runDue();
      const [latest] = (await admin("GET", `/api/integrations/webhooks/${hookId}/deliveries`)).json();
      expect(latest).toMatchObject({ type: "employee.updated", status: "pending", attempts: 1, responseStatus: 500, error: "The receiver answered 500." });
      answer = 200;
      await admin("POST", `/api/integrations/deliveries/${latest.id}/resend`);
      await integrations.runDue();
      const [again] = (await admin("GET", `/api/integrations/webhooks/${hookId}/deliveries`)).json();
      expect(again).toMatchObject({ status: "delivered", attempts: 1 });
    });

    it("adds, finds and changes employees, and pages through them", async () => {
      expect((await v1("POST", "/api/v1/employees", { code: "API-002", name: "X", branch: "Nowhere" })).json()).toMatchObject({ code: "unknown_branch" });
      expect((await v1("POST", "/api/v1/employees", { code: "API-002", name: "X", bank_account_no: "123" })).statusCode).toBe(403);
      expect((await v1("POST", "/api/v1/employees", { name: "No code" })).statusCode).toBe(400);
      const upsert = await v1("PUT", "/api/v1/employees/by-code/API-002", { name: "Shapla Begum" });
      expect(upsert.json()).toMatchObject({ code: "API-002", name: "Shapla Begum" });
      const byCode = (await v1("GET", "/api/v1/employees/by-code/API-001")).json();
      expect(byCode).toMatchObject({ phone: "01711000000", name_bn: "নাসিমা আক্তার" });
      const first = (await v1("GET", "/api/v1/employees?limit=1&status=all")).json();
      expect(first.data).toHaveLength(1);
      const second = (await v1("GET", `/api/v1/employees?limit=1&status=all&cursor=${first.next_cursor}`)).json();
      expect(second.data[0].id).toBeGreaterThan(first.data[0].id);
      expect((await v1("GET", "/api/v1/employees?search=shapla")).json().data.map((e: { code: string }) => e.code)).toEqual(["API-002"]);
      const recent = (await v1("GET", `/api/v1/employees?status=all&updated_since=${encodeURIComponent(new Date(Date.now() - 60_000).toISOString())}`)).json();
      expect(recent.data.map((e: { code: string }) => e.code)).toEqual(expect.arrayContaining(["API-001", "API-002"]));
    });

    it("asks for and decides leave, with the balance checked", async () => {
      const emp = (await v1("GET", "/api/v1/employees/by-code/API-001")).json();
      const types = (await v1("GET", "/api/v1/leave/types")).json();
      const cl = types.find((t: { code: string }) => t.code === "CL");
      const check = (await v1("POST", "/api/v1/leave/check", { employee_id: emp.id, leave_type_id: cl.id, from: "2026-12-20", to: "2026-12-21" })).json();
      expect(check).toMatchObject({ allowed: true, days: 2 });
      const asked = await v1("POST", "/api/v1/leave/requests", { employee_id: emp.id, leave_type_id: cl.id, from: "2026-12-20", to: "2026-12-21", reason: "Wedding" });
      expect(asked.statusCode).toBe(201);
      expect(asked.json()).toMatchObject({ status: "pending", days: 2, leave_type: { code: "CL" }, requested_by: "API key: ERP" });
      const decided = await v1("POST", `/api/v1/leave/requests/${asked.json().id}/decision`, { decision: "approve", note: "OK" });
      expect(decided.json()).toMatchObject({ status: "approved", decided_by: "API key: ERP", decision_note: "OK" });
      expect((await v1("POST", `/api/v1/leave/requests/${asked.json().id}/decision`, { decision: "reject" })).statusCode).toBe(409);
      const balances = (await v1("GET", `/api/v1/leave/balances?employee_id=${emp.id}&year=2026`)).json();
      expect(balances.data[0].balances.find((b: { leave_type: { code: string } }) => b.leave_type.code === "CL")).toMatchObject({ used: 2 });
      await integrations.runDue();
      const types2 = received.map((r) => JSON.parse(r.body).type);
      expect(types2).toEqual(expect.arrayContaining(["leave.requested", "leave.approved"]));
      const log = (await admin("GET", "/api/activity?limit=5")).json();
      expect(JSON.stringify(log)).toContain("API key: ERP");
    });

    it("keeps an event feed for programs that poll", async () => {
      const all = (await v1("GET", "/api/v1/events?limit=500")).json();
      const kinds = all.data.map((e: { type: string }) => e.type);
      expect(kinds).toEqual(expect.arrayContaining(["employee.created", "employee.updated", "leave.requested", "leave.approved"]));
      expect(kinds).not.toContain("webhook.test");
      const onlyLeave = (await v1("GET", "/api/v1/events?types=leave.approved")).json();
      expect(onlyLeave.data.every((e: { type: string }) => e.type === "leave.approved")).toBe(true);
      expect((await v1("GET", "/api/v1/events?types=nonsense")).statusCode).toBe(400);
      const last = all.data[all.data.length - 1].id.replace("evt_", "");
      expect((await v1("GET", `/api/v1/events?cursor=${last}`)).json().data).toEqual([]);
    });

    it("serves the same tools to AI agents over MCP", async () => {
      const init = (await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } })).json();
      expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "opentipsoi" }, capabilities: { tools: {} } });
      expect((await mcp({ jsonrpc: "2.0", method: "notifications/initialized" })).statusCode).toBe(202);
      const tools = (await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json().result.tools;
      const names = tools.map((t: { name: string }) => t.name);
      expect(names).toEqual(expect.arrayContaining(["get_today_overview", "list_employees", "request_leave"]));
      expect(names).not.toContain("get_payslips"); // no payroll:read
      expect(names).not.toContain("upsert_employee_by_code"); // REST only
      expect(tools.find((t: { name: string }) => t.name === "list_employees").inputSchema).toMatchObject({ type: "object", properties: { search: { type: "string" } } });
      const found = (await mcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_employees", arguments: { search: "nasima" } } })).json();
      expect(found.result.structuredContent.data[0]).toMatchObject({ code: "API-001" });
      const bad = (await mcp({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_daily_attendance", arguments: { from: "2026-01-01", to: "2026-03-01" } } })).json();
      expect(bad.result).toMatchObject({ isError: true, content: [{ text: "Ask for at most 31 days at a time." }] });
      expect((await mcp({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "get_payslips", arguments: { month: "2026-11" } } })).json().result.isError).toBe(true);
      expect((await mcp({ jsonrpc: "2.0", id: 6, method: "nope" })).json().error.code).toBe(-32601);
      expect((await mcp({ jsonrpc: "2.0", id: 7, method: "ping" }, { origin: "https://evil.example" })).statusCode).toBe(403);
      expect((await app.inject({ method: "GET", url: "/mcp", headers: { authorization: `Bearer ${key}` } })).statusCode).toBe(405);
    });

    it("stops a revoked key at once", async () => {
      expect((await admin("DELETE", `/api/integrations/keys/${keyId}`)).statusCode).toBe(200);
      expect((await v1("GET", "/api/v1")).json()).toMatchObject({ code: "invalid_key" });
      expect((await mcp({ jsonrpc: "2.0", id: 1, method: "ping" })).statusCode).toBe(401);
    });
  });
});
