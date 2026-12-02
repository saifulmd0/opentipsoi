import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { DeviceGateway, ipAllowed } from "../src/devices/gateway.js";
import { CommandError } from "../src/devices/session.js";
import { deleteUser, getAllUsers, getDeviceStatus, getUser, setUser, startRemoteEnroll } from "../src/devices/commands.js";
import { MemoryDeviceStore } from "../src/devices/store.js";
import { P205Simulator, type SimulatorOptions } from "../src/sim/p205-simulator.js";

const logger = pino({ level: "silent" });
const SERIAL = "P20500042";

let store: MemoryDeviceStore;
let gateway: DeviceGateway;
let url: string;
const sims: P205Simulator[] = [];

async function startGateway(overrides: Partial<ConstructorParameters<typeof DeviceGateway>[0]> = {}) {
  store = new MemoryDeviceStore();
  gateway = new DeviceGateway({
    store,
    logger,
    autoApprove: false,
    idleTimeoutMs: 60_000,
    defaultUtcOffsetMinutes: 360,
    ...overrides,
  });
  const address = await gateway.listen(0, "127.0.0.1");
  url = `ws://127.0.0.1:${address.port}`;
}

function sim(opts: Partial<SimulatorOptions> = {}) {
  const s = new P205Simulator({
    url,
    serial: SERIAL,
    users: [
      { userId: "1001", name: "Demo User", card: "1", fingers: [0] },
      { userId: "1002", name: "রহিম উদ্দিন", password: "1234", face: true },
      { userId: "1003", name: "Karim Ahmed", fingers: [0, 1], privilege: "Manager" },
    ],
    ...opts,
  });
  sims.push(s);
  return s;
}

async function approved(serial = SERIAL) {
  await store.createDevice({ serial, status: "approved", terminalType: "P205", remoteAddress: "", utcOffsetMinutes: 360 });
}

async function waitUntil(check: () => boolean, ms = 2_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeEach(async () => {
  await startGateway();
});

afterEach(async () => {
  await Promise.all(sims.splice(0).map((s) => s.close()));
  await gateway.close();
});

describe("registration and login", () => {
  it("records an unknown device as pending and refuses it", async () => {
    expect(await sim().connect()).toBe("rejected");
    const [device] = await store.listDevices();
    expect(device).toMatchObject({ serial: SERIAL, status: "pending", terminalType: "Tipsoi Prompt P205" });
    expect(gateway.onlineSerials()).toEqual([]);
  });

  it("lets an approved P205 in even though it sends its serial as CloudId", async () => {
    await approved();
    expect(await sim({ cloudId: SERIAL }).connect()).toBe("online");
    expect(gateway.onlineSerials()).toEqual([SERIAL]);
    expect((await store.findDevice(SERIAL))?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses a wrong CloudId when a communication password is configured", async () => {
    await approved();
    await store.updateDevice(SERIAL, { commPassword: "12345678" });
    expect(await sim({ cloudId: "wrong" }).connect()).toBe("rejected");
    expect(await sim({ cloudId: "12345678" }).connect()).toBe("online");
  });

  it("accepts the communication password as Login token (firmware quirk)", async () => {
    await approved();
    await store.updateDevice(SERIAL, { commPassword: "12345678" });
    expect(await sim({ loginWith: { fixed: "12345678" } }).connect()).toBe("online");
  });

  it("refuses serial-as-token unless that quirk is enabled for the device", async () => {
    await approved();
    expect(await sim({ loginWith: "serial" }).connect()).toBe("rejected");
    await store.updateDevice(SERIAL, { allowSerialAsToken: true });
    expect(await sim({ loginWith: "serial" }).connect()).toBe("online");
  });

  it("refuses a made-up token", async () => {
    await approved();
    expect(await sim({ loginWith: { fixed: "not-the-token" } }).connect()).toBe("rejected");
  });

  it("refuses blocked devices", async () => {
    await approved();
    await store.updateDevice(SERIAL, { status: "blocked" });
    expect(await sim().connect()).toBe("rejected");
  });

  it("enforces the per-device IP allowlist", async () => {
    await approved();
    await store.updateDevice(SERIAL, { allowedIps: "203.0.113.10" });
    expect(await sim().connect()).toBe("rejected");
    await store.updateDevice(SERIAL, { allowedIps: "203.0.113.10, 127.0.0.0/8" });
    expect(await sim().connect()).toBe("online");
  });

  it("replaces an older connection when the same device logs in again", async () => {
    await approved();
    const first = sim();
    const second = sim();
    await first.connect();
    await second.connect();
    await waitUntil(() => first.state === "offline");
    expect(gateway.getSession(SERIAL)).toBeDefined();
    expect(second.state).toBe("online");
  });

  it("ignores events sent before login and does not ack them", async () => {
    await approved();
    const ws = new WebSocket(url);
    await new Promise((r) => ws.once("open", r));
    const replies: string[] = [];
    ws.on("message", (d) => replies.push(d.toString()));
    ws.send(`<Message><DeviceSerialNo>${SERIAL}</DeviceSerialNo><Event>TimeLog_v2</Event><LogID>1</LogID><Time>2026-11-27-T09:00:00Z</Time><UserID>1</UserID><TransID>9</TransID></Message>`);
    await new Promise((r) => setTimeout(r, 100));
    ws.close();
    expect(replies).toEqual([]);
    expect(store.punches).toHaveLength(0);
  });
});

describe("secret path", () => {
  it("only accepts devices on the configured path", async () => {
    await gateway.close();
    await startGateway({ pathSecret: "s3cret-path-0123456789" });
    await approved();
    const base = url;
    // A wrong path gets a plain 404, so to the device it looks like no server is there.
    expect(await sim({ url: base }).connect()).toBe("unreachable");
    expect(await sim({ url: `${base}/s3cret-path-0123456789` }).connect()).toBe("online");
  });
});

describe("devices on the main web port (hosting services)", () => {
  let web: Server;

  async function startWeb(pathSecret?: string) {
    await gateway.close();
    store = new MemoryDeviceStore();
    gateway = new DeviceGateway({ store, logger, autoApprove: false, idleTimeoutMs: 60_000, defaultUtcOffsetMinutes: 360, pathSecret });
    web = createServer((_req, res) => res.end("web app"));
    gateway.attach(web, "/device");
    await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
    return `ws://127.0.0.1:${(web.address() as AddressInfo).port}`;
  }

  afterEach(async () => {
    await Promise.all(sims.splice(0).map((s) => s.close()));
    web.closeAllConnections();
    await new Promise<void>((r) => web.close(() => r()));
  });

  it("accepts devices under /device and nowhere else", async () => {
    const base = await startWeb();
    await approved();
    expect(await sim({ url: `${base}/device` }).connect()).toBe("online");
    expect(await sim({ url: `${base}/` }).connect()).toBe("unreachable");
    expect(await sim({ url: `${base}/devices` }).connect()).toBe("unreachable");
    // Ordinary web requests are untouched.
    expect(await (await fetch(base.replace("ws:", "http:"))).text()).toBe("web app");
  });

  it("requires the secret after the path when one is set", async () => {
    const base = await startWeb("s3cret-path-0123456789");
    await approved();
    expect(await sim({ url: `${base}/device` }).connect()).toBe("unreachable");
    expect(await sim({ url: `${base}/device/s3cret-path-0123456789` }).connect()).toBe("online");
  });
});

describe("events", () => {
  beforeEach(async () => {
    await approved();
  });

  it("answers KeepAlive with server time in the device's clock", async () => {
    const s = sim();
    await s.connect();
    const reply = await s.keepAlive();
    expect(reply.Result).toBe("OK");
    expect(reply.ServerTime).toMatch(/^\d{4}-\d{2}-\d{2}-T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("stores a punch, converting Bangladesh device time to UTC, and acks its TransID", async () => {
    const s = sim();
    await s.connect();
    const at = new Date("2026-11-27T03:05:00Z"); // 09:05 in Dhaka
    const ack = await s.punch("1002", { action: "FP", attendStat: "DutyOn", at });
    expect(ack).toMatchObject({ Response: "TimeLog_v2", Result: "OK", TransID: "1" });
    expect(store.punches).toHaveLength(1);
    expect(store.punches[0]).toMatchObject({
      deviceUserId: "1002",
      verifyMode: "FP",
      attendStatus: "duty_on",
      rawTime: "2026-11-27-T9:05:00Z",
      punchedAt: at,
    });
  });

  it("uses the time zone the device states in the log over the device setting", async () => {
    await store.updateDevice(SERIAL, { utcOffsetMinutes: 0 });
    const s = sim();
    await s.connect();
    const ws = (s as unknown as { ws: WebSocket }).ws;
    const ack = new Promise((r) => ws.once("message", r));
    // Exactly what a P205 sent on 2026-12-01 (unpadded date, local time, UtcTimezoneMinutes).
    ws.send(
      `<?xml version="1.0"?><Message><TerminalType>F500</TerminalType><TerminalID>1</TerminalID><ProductName>Tipsoi Prompt P205</ProductName><DeviceSerialNo>${SERIAL}</DeviceSerialNo><Event>TimeLog_v2</Event><TransID>1518</TransID><LogID>1518</LogID><UtcTimezoneMinutes>360</UtcTimezoneMinutes><Time>2026-12-1-T21:11:13Z</Time><UserID>600045</UserID><Action>FP</Action><AttendStat>DutyOff</AttendStat><APStat>None</APStat><JobCode>0</JobCode><Photo>No</Photo></Message>`,
    );
    expect(String(await ack)).toContain("<TransID>1518</TransID><Result>OK</Result>");
    expect(store.punches[0]?.punchedAt?.toISOString()).toBe("2026-12-01T15:11:13.000Z");
  });

  it("does not double-count a punch the device re-sends after a lost ack", async () => {
    const s = sim();
    await s.connect();
    await s.punch("1001");
    const ack = await s.replayLastPunch();
    expect(ack.Result).toBe("OK");
    expect(store.punches).toHaveLength(1);
  });

  it("delivers punches made while the server was unreachable once the device is back", async () => {
    const s = sim();
    await s.punch("1001"); // offline: kept on the device
    await s.punch("1003");
    expect(s.unackedCount).toBe(2);
    await s.connect();
    await waitUntil(() => s.unackedCount === 0);
    expect(store.punches.map((p) => p.deviceUserId).sort()).toEqual(["1001", "1003"]);
  });

  it("emits a live punch event", async () => {
    const s = sim();
    await s.connect();
    const seen: string[] = [];
    gateway.on("punch", (p) => seen.push(`${p.deviceSerial}:${p.deviceUserId}`));
    await s.punch("1003");
    expect(seen).toEqual([`${SERIAL}:1003`]);
  });

  it("answers Fail when the punch cannot be stored so the device retries", async () => {
    const s = sim();
    await s.connect();
    store.savePunch = async () => {
      throw new Error("database down");
    };
    const ack = await s.punch("1001");
    expect(ack?.Result).toBe("Fail");
    expect(s.unackedCount).toBe(1);
  });
});

describe("server commands", () => {
  beforeEach(async () => {
    await approved();
  });

  it("downloads every user with the First/Next loop and decodes names and cards", async () => {
    const s = sim();
    await s.connect();
    const users = await getAllUsers(gateway.getSession(SERIAL)!);
    expect(users.map((u) => [u.userId, u.name, u.card, u.fingers, u.faceEnrolled, u.hasPassword])).toEqual([
      ["1001", "Demo User", "1", [0], false, false],
      ["1002", "রহিম উদ্দিন", null, [], true, true],
      ["1003", "Karim Ahmed", null, [0, 1], false, false],
    ]);
  });

  it("retries a user-list step the device ignored (busy in its menu)", async () => {
    const s = sim();
    await s.connect();
    const session = gateway.getSession(SERIAL)!;
    // Ignore the first "next" request only, like a P205 whose menu is open.
    let ignored = false;
    const original = (s as unknown as { onCommand: (f: Record<string, string>) => void }).onCommand.bind(s);
    (s as unknown as { onCommand: (f: Record<string, string>) => void }).onCommand = (f) => {
      if (f.Request === "GetNextUserDataExt" && !ignored) {
        ignored = true;
        return;
      }
      original(f);
    };
    const timeout = session.request.bind(session);
    session.request = (name, fields, _ms, opts) => timeout(name, fields, 300, opts);
    const users = await getAllUsers(session);
    expect(ignored).toBe(true);
    expect(users.map((u) => u.userId)).toEqual(["1001", "1002", "1003"]);
  });

  it("returns an empty list for a device with no users", async () => {
    const s = sim({ users: [] });
    await s.connect();
    expect(await getAllUsers(gateway.getSession(SERIAL)!)).toEqual([]);
  });

  it("creates, reads and deletes a user", async () => {
    const s = sim();
    await s.connect();
    const session = gateway.getSession(SERIAL)!;
    await setUser(session, { userId: "2001", name: "নতুন কর্মী", card: "778899" });
    expect(await getUser(session, "2001")).toMatchObject({ name: "নতুন কর্মী", card: "778899" });
    await deleteUser(session, "2001");
    expect(await getUser(session, "2001")).toBeNull();
  });

  it("surfaces the device's 'No Certificates' error", async () => {
    const s = sim();
    await s.connect();
    await expect(setUser(gateway.getSession(SERIAL)!, { userId: "3001", name: "No Creds" })).rejects.toMatchObject({
      code: "device_failed",
      message: expect.stringContaining("No Certificates"),
    });
  });

  it("reads device status counters", async () => {
    const s = sim();
    await s.connect();
    expect(await getDeviceStatus(gateway.getSession(SERIAL)!)).toMatchObject({ UserCount: "3", FaceCount: "1", CardCount: "1" });
  });

  it("reports MenuProcessing when someone is using the device menu", async () => {
    const s = sim();
    await s.connect();
    s.menuOpen = true;
    expect(await startRemoteEnroll(gateway.getSession(SERIAL)!, { userId: "1001", kind: "finger" })).toBe("MenuProcessing");
  });

  it("starts remote enrollment", async () => {
    const s = sim();
    await s.connect();
    expect(await startRemoteEnroll(gateway.getSession(SERIAL)!, { userId: "1001", kind: "finger", fingerNo: 2 })).toBe("Success");
    expect(s.commandsReceived.at(-1)).toMatchObject({ Request: "RemoteEnroll", Backup: "RemoteEnrollFP", FingerNo: "2" });
  });

  it("sends one command at a time even when several are requested at once", async () => {
    const s = sim();
    await s.connect();
    const session = gateway.getSession(SERIAL)!;
    const results = await Promise.all([getUser(session, "1001"), getUser(session, "1002"), getUser(session, "1003")]);
    expect(results.map((u) => u?.userId)).toEqual(["1001", "1002", "1003"]);
  });

  it("times out a command the device never answers and keeps the queue moving", async () => {
    const s = sim();
    await s.connect();
    const session = gateway.getSession(SERIAL)!;
    s.ignoreCommands.add("GetDeviceStatusAll");
    await expect(session.request("GetDeviceStatusAll", {}, 200)).rejects.toMatchObject({ code: "timeout" });
    expect((await getUser(session, "1001"))?.name).toBe("Demo User");
  });

  it("drops a reply that belongs to a different user than the command in flight", async () => {
    const s = sim();
    await s.connect();
    const session = gateway.getSession(SERIAL)!;
    s.ignoreCommands.add("GetUserData");
    const pending = session.request("GetUserData", { UserID: "1001" }, 300);
    session.handleReply({ Response: "GetUserData", UserID: "9999", Result: "OK" });
    await expect(pending).rejects.toMatchObject({ code: "timeout" });
  });

  it("fails pending commands immediately when the device disconnects", async () => {
    const s = sim();
    await s.connect();
    const session = gateway.getSession(SERIAL)!;
    s.ignoreCommands.add("GetDeviceInfoAll");
    const pending = session.request("GetDeviceInfoAll");
    await s.close();
    await expect(pending).rejects.toBeInstanceOf(CommandError);
    await expect(pending).rejects.toMatchObject({ code: "disconnected" });
  });
});

describe("ipAllowed", () => {
  it("matches single addresses, CIDR ranges and IPv4-mapped IPv6", () => {
    expect(ipAllowed(null, "1.2.3.4")).toBe(true);
    expect(ipAllowed("203.0.113.10", "::ffff:203.0.113.10")).toBe(true);
    expect(ipAllowed("10.0.0.0/8", "10.20.30.40")).toBe(true);
    expect(ipAllowed("10.0.0.0/8", "11.0.0.1")).toBe(false);
    expect(ipAllowed("203.0.113.10", "unknown")).toBe(false);
  });
});
