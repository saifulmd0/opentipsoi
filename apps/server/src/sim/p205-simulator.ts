import { WebSocket } from "ws";
import {
  buildMessage,
  encodeCardNumber,
  encodeUserName,
  parseMessage,
  type OutgoingFields,
  type XmlFields,
} from "@opentipsoi/protocol";

export interface SimUser {
  userId: string;
  name: string;
  privilege?: "User" | "Manager" | "Administrator";
  card?: string;
  password?: string;
  fingers?: number[];
  face?: boolean;
}

/** The real P205 writes times without zero padding, e.g. 2026-12-1-T9:05:00Z. */
function p205Time(date: Date, utcOffsetMinutes: number): string {
  const wall = new Date(date.getTime() + utcOffsetMinutes * 60_000);
  return `${wall.getUTCFullYear()}-${wall.getUTCMonth() + 1}-${wall.getUTCDate()}-T${wall.getUTCHours()}:${String(wall.getUTCMinutes()).padStart(2, "0")}:${String(wall.getUTCSeconds()).padStart(2, "0")}Z`;
}

export interface SimulatorOptions {
  url: string;
  serial: string;
  terminalType?: string;
  /** What the device sends as CloudId. Real P205 firmware sends its serial number. */
  cloudId?: string;
  /** Which value the device presents at Login. */
  loginWith?: "issued-token" | "serial" | { fixed: string };
  utcOffsetMinutes?: number;
  users?: SimUser[];
  onLog?: (line: string) => void;
}

interface Waiter {
  match: (f: XmlFields) => boolean;
  resolve: (f: XmlFields) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Behaves like a Tipsoi Prompt P205 talking to a server, based on the vendor's
 * protocol PDF and device_simulator.py, including the quirks they document.
 * Unacknowledged punches are kept and re-sent after the next login, which is
 * what we expect the real device to do (to be confirmed on hardware).
 */
export class P205Simulator {
  readonly users = new Map<string, SimUser>();
  /** Server commands this simulator will silently ignore (to test timeouts). */
  readonly ignoreCommands = new Set<string>();
  readonly commandsReceived: XmlFields[] = [];
  /**
   * Someone is using the device's menu. A real P205 then ignores server commands,
   * except RemoteEnroll which answers MenuProcessing (seen 2026-12-01).
   */
  menuOpen = false;
  /** Every log the device holds, oldest first, like the P205's log memory. */
  readonly storedLogs: OutgoingFields[] = [];
  /** Biometric templates by "user:finger" (finger 0-9) or "user:face". */
  readonly templates = new Map<string, string>();
  private glogFilter: { start?: string; end?: string } = {};
  state: "offline" | "online" | "rejected" = "offline";

  private ws: WebSocket | null = null;
  private waiters: Waiter[] = [];
  private unacked = new Map<string, OutgoingFields>();
  private listCursor = 0;
  private nextLogId = 1;
  private nextTransId = 1;
  private token = "";
  private lastPunch: OutgoingFields | null = null;

  get url() {
    return this.opts.url;
  }

  constructor(private readonly opts: SimulatorOptions) {
    for (const user of opts.users ?? []) this.users.set(user.userId, user);
  }

  get unackedCount(): number {
    return this.unacked.size;
  }

  private log(line: string) {
    this.opts.onLog?.(line);
  }

  private header(): OutgoingFields {
    return {
      TerminalType: this.opts.terminalType ?? "F500",
      TerminalID: "1",
      ProductName: "Tipsoi Prompt P205",
      DeviceSerialNo: this.opts.serial,
      DeviceUID: "E9C100A9-SIMULATE",
    };
  }

  private clock() {
    return { utcOffsetMinutes: this.opts.utcOffsetMinutes ?? 360 };
  }

  private send(fields: OutgoingFields) {
    this.ws?.send(buildMessage(fields));
  }

  private waitFor(match: (f: XmlFields) => boolean, timeoutMs = 5_000): Promise<XmlFields> {
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        match,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          reject(new Error("timed out waiting for server"));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  /** Connect, Register and Login. "unreachable" means no server answered at all. */
  async connect(): Promise<"online" | "rejected" | "unreachable"> {
    const ws = new WebSocket(this.opts.url);
    this.ws = ws;
    ws.on("message", (data) => this.onMessage(data.toString()));
    ws.on("close", () => {
      this.state = this.state === "rejected" ? "rejected" : "offline";
      for (const w of this.waiters) {
        clearTimeout(w.timer);
        w.reject(new Error("connection closed"));
      }
      this.waiters = [];
    });
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
        ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
      });
    } catch (err) {
      this.log(`cannot reach server: ${(err as Error).message}`);
      this.state = "offline";
      return "unreachable";
    }
    try {

      const registered = this.waitFor((f) => f.Response === "Register");
      this.send({
        Request: "Register",
        TerminalType: this.opts.terminalType ?? "F500",
        ProductName: "Tipsoi Prompt P205",
        DeviceSerialNo: this.opts.serial,
        CloudId: this.opts.cloudId ?? this.opts.serial,
      });
      const reg = await registered;
      if (reg.Result !== "OK") return this.reject("register");
      this.token = reg.Token ?? "";

      const loginWith = this.opts.loginWith ?? "issued-token";
      const token = loginWith === "issued-token" ? this.token : loginWith === "serial" ? this.opts.serial : loginWith.fixed;
      const loggedIn = this.waitFor((f) => f.Response === "Login");
      this.send({ Request: "Login", DeviceSerialNo: this.opts.serial, Token: token });
      const login = await loggedIn;
      if (login.Result !== "OK") return this.reject("login");
    } catch (err) {
      this.log(`connect failed: ${(err as Error).message}`);
      this.state = "rejected";
      return "rejected";
    }

    this.state = "online";
    this.log(`online as ${this.opts.serial}`);
    for (const message of [...this.unacked.values()]) this.send(message);
    return "online";
  }

  private reject(stage: string): "rejected" {
    this.log(`${stage} refused by server`);
    this.state = "rejected";
    this.ws?.close();
    return "rejected";
  }

  async keepAlive(): Promise<XmlFields> {
    const reply = this.waitFor((f) => f.Response === "KeepAlive");
    this.send({ ...this.header(), Event: "KeepAlive", DevTime: p205Time(new Date(), this.clock().utcOffsetMinutes) });
    return reply;
  }

  /** Simulate someone verifying at the terminal. Resolves with the server's ack. */
  async punch(
    userId: string,
    opts: { action?: string; attendStat?: string; at?: Date; waitForAck?: boolean } = {},
  ): Promise<XmlFields | null> {
    const transId = String(this.nextTransId++);
    const message: OutgoingFields = {
      ...this.header(),
      Event: "TimeLog_v2",
      TransID: transId,
      LogID: this.nextLogId++,
      UtcTimezoneMinutes: this.clock().utcOffsetMinutes,
      Time: p205Time(opts.at ?? new Date(), this.clock().utcOffsetMinutes),
      UserID: userId,
      Action: opts.action ?? "FP",
      AttendStat: opts.attendStat ?? "DutyOn",
      APStat: "None",
      JobCode: 0,
      Photo: "No",
    };
    this.unacked.set(transId, message);
    this.lastPunch = message;
    this.storedLogs.push(message);
    if (this.state !== "online") return null;
    const ack = this.waitFor((f) => f.Response === "TimeLog_v2" && f.TransID === transId);
    this.send(message);
    if (opts.waitForAck === false) return null;
    return ack;
  }

  /** Logs made before the device was connected: stored, never sent live. */
  addStoredLogs(entries: { userId: string; at: Date; action?: string; attendStat?: string }[]) {
    for (const e of entries) {
      this.storedLogs.push({
        ...this.header(),
        LogID: this.nextLogId++,
        UtcTimezoneMinutes: this.clock().utcOffsetMinutes,
        Time: p205Time(e.at, this.clock().utcOffsetMinutes),
        UserID: e.userId,
        Action: e.action ?? "FP",
        AttendStat: e.attendStat ?? "DutyOn",
        APStat: "None",
        JobCode: 0,
        Photo: "No",
      });
    }
  }

  /** Re-send the most recent punch exactly as before, as a device does when an ack was lost. */
  async replayLastPunch(): Promise<XmlFields> {
    if (!this.lastPunch) throw new Error("no punch to replay");
    const transId = String(this.lastPunch.TransID);
    const ack = this.waitFor((f) => f.Response === "TimeLog_v2" && f.TransID === transId);
    this.send(this.lastPunch);
    return ack;
  }

  async close(): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      ws.once("close", () => resolve());
      ws.close();
    });
  }

  private onMessage(raw: string) {
    let f: XmlFields;
    try {
      f = parseMessage(raw);
    } catch {
      return;
    }
    if (f.Response === "TimeLog_v2" && f.Result === "OK" && f.TransID) this.unacked.delete(f.TransID);
    const waiter = this.waiters.find((w) => w.match(f));
    if (waiter) {
      this.waiters = this.waiters.filter((w) => w !== waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(f);
    }
    if (f.Request) this.onCommand(f);
  }

  private userFields(user: SimUser): OutgoingFields {
    const mask = (user.fingers ?? []).reduce((m, n) => m | (1 << n), 0);
    return {
      UserID: user.userId,
      Name: encodeUserName(user.name),
      Privilege: user.privilege ?? "User",
      Depart: 0,
      Enabled: "Yes",
      TimeSet1: 0,
      TimeSet2: 0,
      TimeSet3: 0,
      TimeSet4: 0,
      TimeSet5: 0,
      Card: user.card ? encodeCardNumber(user.card) : "",
      PWD: user.password ?? "",
      Fingers: mask,
      FaceEnrolled: user.face ? "Yes" : "No",
    };
  }

  private onCommand(f: XmlFields) {
    const command = f.Request!;
    this.commandsReceived.push(f);
    if (this.ignoreCommands.has(command)) return;
    const reply = (fields: OutgoingFields) => this.send({ ...this.header(), Response: command, ...fields });
    if (this.menuOpen) {
      if (command === "RemoteEnroll") reply({ ResultCode: "MenuProcessing" });
      return;
    }
    const sorted = [...this.users.values()].sort((a, b) => Number(a.userId) - Number(b.userId));

    switch (command) {
      case "GetUserData": {
        const user = this.users.get(f.UserID ?? "");
        return user ? reply({ ...this.userFields(user), Result: "OK" }) : reply({ UserID: f.UserID, Result: "Fail" });
      }
      case "GetFirstUserData":
      case "GetNextUserData":
      case "GetNextUserDataExt": {
        if (command === "GetFirstUserData") this.listCursor = 0;
        // Ext names the previous user: continue right after it (stateless, like the real P205).
        if (command === "GetNextUserDataExt") this.listCursor = sorted.findIndex((u) => u.userId === f.UserID) + 1;
        const user = sorted[this.listCursor++];
        if (!user) return reply({ More: "No", Result: "Fail" });
        return reply({ ...this.userFields(user), More: this.listCursor < sorted.length ? "Yes" : "No", Result: "OK" });
      }
      case "SetUserData": {
        const id = f.UserID ?? "";
        if (f.Type === "Delete") {
          const existed = this.users.delete(id);
          return reply({ UserID: id, Type: "Delete", Result: existed ? "OK" : "Fail" });
        }
        const user = this.users.get(id) ?? { userId: id, name: "" };
        if (f.Name !== undefined) user.name = Buffer.from(f.Name, "base64").toString("utf16le");
        if (f.Card !== undefined) user.card = f.Card ? BigInt(Buffer.from(f.Card, "base64").readUInt32LE()).toString() : undefined;
        if (f.PWD !== undefined) user.password = f.PWD || undefined;
        const hasCredential = Boolean(user.card || user.password || user.fingers?.length || user.face);
        if (!hasCredential && f.AllowNoCertificate !== "Yes") {
          return reply({ UserID: id, Type: "Set", Result: "Fail", Error: "No Certificates" });
        }
        this.users.set(id, user);
        return reply({ UserID: id, Type: "Set", Result: "OK" });
      }
      case "GetDeviceStatusAll": {
        const all = [...this.users.values()];
        return reply({
          ManagerCount: all.filter((u) => (u.privilege ?? "User") !== "User").length,
          UserCount: all.length,
          FaceCount: all.filter((u) => u.face).length,
          FpCount: all.reduce((n, u) => n + (u.fingers?.length ?? 0), 0),
          CardCount: all.filter((u) => u.card).length,
          PwdCount: all.filter((u) => u.password).length,
          DoorStatus: 0,
          AlarmStatus: 0,
        });
      }
      case "GetGlogPosInfo": {
        const first = this.storedLogs[0]?.LogID ?? 0;
        // A real P205 answers without <Result>.
        return reply({ LogCount: this.storedLogs.length, StartPos: first, MaxCount: 150000 });
      }
      case "GetFirstGlog":
      case "GetNextGlog": {
        if (command === "GetFirstGlog") this.glogFilter = { start: f.StartTime, end: f.EndTime };
        const pos = Number(f.BeginLogPos ?? 0);
        const wall = (t: string) => {
          const m = /^(\d{4})-(\d{1,2})-(\d{1,2})-T(\d{1,2}):(\d{2}):(\d{2})Z$/.exec(t);
          return m ? `${m[1]}${m[2]!.padStart(2, "0")}${m[3]!.padStart(2, "0")}${m[4]!.padStart(2, "0")}${m[5]}${m[6]}` : "";
        };
        const { start, end } = this.glogFilter;
        const hit = this.storedLogs.find(
          (l) => Number(l.LogID) >= pos && (!start || wall(String(l.Time)) >= wall(start)) && (!end || wall(String(l.Time)) <= wall(end)),
        );
        if (!hit) return reply({ Result: "Fail" });
        const { Event: _e, TransID: _t, ...log } = hit;
        return reply({ ...log, ...this.header(), Result: "OK" });
      }
      case "GetFingerData": {
        const data = this.templates.get(`${f.UserID}:${f.FingerNo}`);
        return reply({ UserID: f.UserID, FingerNo: f.FingerNo, Duress: "No", ...(data ? { FingerData: data } : {}) });
      }
      case "SetFingerData": {
        const user = this.users.get(f.UserID ?? "");
        if (!user || !f.FingerData) return reply({ UserID: f.UserID, Result: "Fail" });
        this.templates.set(`${f.UserID}:${f.FingerNo}`, f.FingerData);
        user.fingers = [...new Set([...(user.fingers ?? []), Number(f.FingerNo)])].sort();
        return reply({ UserID: f.UserID, Result: "OK" });
      }
      case "GetFaceData": {
        const data = this.templates.get(`${f.UserID}:face`);
        return reply({ UserID: f.UserID, FaceEnrolled: data ? "Yes" : "No", ...(data ? { FaceData: data } : {}), Result: "OK" });
      }
      case "SetFaceData": {
        const user = this.users.get(f.UserID ?? "");
        if (!user || !f.FaceData) return reply({ UserID: f.UserID, Result: "Fail" });
        this.templates.set(`${f.UserID}:face`, f.FaceData);
        user.face = true;
        return reply({ UserID: f.UserID, Result: "OK" });
      }
      case "GetDeviceInfoAll":
        return reply({ ManagersNumber: 10, MachineID: 1, Language: "English", LockReleaseTime: 5 });
      case "RemoteEnroll":
        return reply({ ResultCode: "Success" });
      case "ExitRemoteEnroll":
        return reply({ ResultCode: "SuccessExitRemoteEnroll" });
      default:
        this.log(`unsupported command ${command}`);
    }
  }
}
