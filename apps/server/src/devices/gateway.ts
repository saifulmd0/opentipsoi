import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { BlockList, isIP, type AddressInfo } from "node:net";
import { EventEmitter } from "node:events";
import { WebSocketServer, type WebSocket } from "ws";
import type { Logger } from "pino";
import {
  formatDeviceTime,
  normalizeAttendStatus,
  parseDeviceTime,
  parseMessage,
  type XmlFields,
} from "@opentipsoi/protocol";
import { DeviceSession } from "./session.js";
import { punchFromFields } from "./punch.js";
import type { DeviceRecord, DeviceStore, StoredPunch } from "./store.js";

export interface GatewayOptions {
  store: DeviceStore;
  logger: Logger;
  /** New serials are approved automatically. Only for development. */
  autoApprove: boolean;
  /** Close a connection that sends nothing for this long; the device reconnects by itself. */
  idleTimeoutMs: number;
  defaultUtcOffsetMinutes: number;
  /** If set, devices must connect to ws://host:port/<pathSecret>. */
  pathSecret?: string;
  /** Use X-Forwarded-For for the device address (only behind a trusted reverse proxy). */
  trustProxy?: boolean | string[];
}

export interface GatewayEvents {
  "device:discovered": [DeviceRecord];
  "device:online": [DeviceRecord];
  "device:offline": [DeviceRecord];
  punch: [StoredPunch & { deviceSerial: string }];
}

const MAX_MESSAGE_BYTES = 16 * 1024 * 1024; // log photos arrive base64 encoded inline

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function toInt(value: string | undefined): number | null {
  if (value === undefined || !/^-?\d+$/.test(value.trim())) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

/** Strip the IPv4-mapped IPv6 prefix Node reports for IPv4 clients. */
export function normalizeIp(address: string): string {
  return address.startsWith("::ffff:") && isIP(address.slice(7)) === 4 ? address.slice(7) : address;
}

/** True if `address` matches the device's allowlist ("1.2.3.4, 10.0.0.0/8"). Empty list allows all. */
export function ipAllowed(allowlist: string | null, address: string): boolean {
  const entries = (allowlist ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  if (entries.length === 0) return true;
  const ip = normalizeIp(address);
  const family = isIP(ip);
  if (family === 0) return false;
  const list = new BlockList();
  for (const entry of entries) {
    const [base, prefix] = entry.split("/");
    const baseFamily = isIP(base ?? "");
    if (baseFamily === 0) continue;
    const type = baseFamily === 4 ? "ipv4" : "ipv6";
    if (prefix === undefined) list.addAddress(base!, type);
    else list.addSubnet(base!, Number(prefix), type);
  }
  return list.check(ip, family === 4 ? "ipv4" : "ipv6");
}

/** Remove inline images before logging a raw message. */
function redactForLog(raw: string): string {
  return raw.replace(/<(LogImage|PhotoData|FaceData|FingerData)>[^<]*<\/\1>/g, "<$1>[redacted]</$1>").slice(0, 2000);
}

export class DeviceGateway extends EventEmitter<GatewayEvents> {
  private readonly sessions = new Map<string, DeviceSession>();
  private readonly allConnections = new Set<DeviceSession>();
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  private httpServer: Server | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly log: Logger;

  constructor(private readonly opts: GatewayOptions) {
    super();
    this.log = opts.logger.child({ component: "gateway" });
  }

  /**
   * Listen on a port of its own, so devices use ws://host:<port>/ (plus the secret path if set).
   * Suits a PC, VPS or router where any port can be opened.
   */
  async listen(port: number, host: string): Promise<AddressInfo> {
    const server = createServer((_req, res) => {
      res.writeHead(426, { "content-type": "text/plain" }).end("OpenTipsoi device gateway: WebSocket only\n");
    });
    this.attach(server, "");
    this.httpServer = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => resolve());
    });
    const address = server.address() as AddressInfo;
    this.log.info({ port: address.port, host }, "device gateway listening");
    return address;
  }

  /**
   * Also accept devices on an existing web server under `basePath`, e.g. wss://app.example.com/device.
   * App hosting services usually expose only one HTTPS port, and this is how devices reach it there.
   */
  attach(server: Server, basePath: string): void {
    server.on("upgrade", (req, socket, head) => {
      if (!this.pathAllowed(req.url, basePath)) {
        socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, req));
    });
    this.idleTimer ??= setInterval(() => this.closeIdle(), Math.min(this.opts.idleTimeoutMs, 15_000));
  }

  async close(): Promise<void> {
    if (this.idleTimer) clearInterval(this.idleTimer);
    for (const session of this.allConnections) session.close("server shutting down");
    this.wss.close();
    await new Promise<void>((resolve) => (this.httpServer ? this.httpServer.close(() => resolve()) : resolve()));
  }

  /** The logged-in session for a device, if it is connected right now. */
  getSession(serial: string): DeviceSession | undefined {
    return this.sessions.get(serial);
  }

  onlineSerials(): string[] {
    return [...this.sessions.keys()];
  }

  private pathAllowed(url: string | undefined, basePath: string): boolean {
    const path = (url ?? "/").split("?")[0]!.replace(/\/+$/, "");
    const expected = `${basePath.replace(/\/+$/, "")}${this.opts.pathSecret ? `/${this.opts.pathSecret}` : ""}`;
    // On its own port with no secret, the device may use any path (some firmware sends "/").
    if (!expected) return true;
    return sameSecret(path, expected);
  }

  private remoteAddress(req: IncomingMessage): string {
    const proxy = this.opts.trustProxy;
    const peer = normalizeIp(req.socket.remoteAddress ?? "unknown");
    if (proxy === true || (Array.isArray(proxy) && proxy.includes(peer))) {
      const forwarded = req.headers["x-forwarded-for"];
      const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
      if (first) return first;
    }
    return normalizeIp(req.socket.remoteAddress ?? "unknown");
  }

  private onConnection(ws: WebSocket, req: IncomingMessage): void {
    const remoteAddress = this.remoteAddress(req);
    const session = new DeviceSession(ws, remoteAddress, this.log.child({ remoteAddress }));
    this.allConnections.add(session);
    this.log.info({ remoteAddress }, "device connected");

    // Handle inbound messages strictly in order: a punch must be stored before the next one is acked.
    let inbound: Promise<void> = Promise.resolve();
    ws.on("message", (data, isBinary) => {
      session.lastMessageAt = Date.now();
      const raw = isBinary ? Buffer.from(data as Buffer).toString("utf8") : data.toString();
      inbound = inbound.then(() => this.onMessage(session, raw)).catch((err) => {
        this.log.error({ err, serial: session.serial }, "failed to handle device message");
      });
    });
    ws.on("close", (code) => {
      this.allConnections.delete(session);
      session.close(`socket closed (${code})`);
      const serial = session.serial;
      if (serial && this.sessions.get(serial) === session) {
        this.sessions.delete(serial);
        this.log.info({ serial, code }, "device offline");
        if (session.device) this.emit("device:offline", session.device);
      }
    });
    ws.on("error", (err) => this.log.warn({ err, serial: session.serial }, "device socket error"));
  }

  private async onMessage(session: DeviceSession, raw: string): Promise<void> {
    this.log.debug({ serial: session.serial, message: redactForLog(raw) }, "device -> server");
    let fields: XmlFields;
    try {
      fields = parseMessage(raw);
    } catch (err) {
      this.log.warn({ err, message: redactForLog(raw) }, "unparseable message from device");
      return;
    }

    if (fields.Request === "Register") return this.handleRegister(session, fields);
    if (fields.Request === "Login") return this.handleLogin(session, fields);

    if (session.state !== "online" || !session.device) {
      // Not acknowledged on purpose: the device keeps unacked logs and resends after login.
      this.log.warn({ request: fields.Request, event: fields.Event }, "message before login ignored");
      return;
    }
    if (fields.Event) return this.handleEvent(session, session.device, fields);
    if (fields.Response !== undefined) return session.handleReply(fields);
    this.log.warn({ fields: Object.keys(fields) }, "unrecognised message shape");
  }

  private async handleRegister(session: DeviceSession, f: XmlFields): Promise<void> {
    const serial = (f.DeviceSerialNo ?? "").trim();
    const reject = (why: string) => {
      this.log.warn({ serial, remoteAddress: session.remoteAddress, why }, "register refused");
      session.send({ Response: "Register", DeviceSerialNo: serial, Result: "Fail" });
      session.close(`register refused: ${why}`);
    };
    if (!serial || serial.length > 64) return reject("missing or oversized serial");

    let device = await this.opts.store.findDevice(serial);
    if (!device) {
      device = await this.opts.store.createDevice({
        serial,
        status: this.opts.autoApprove ? "approved" : "pending",
        // A P205 reports TerminalType "F500"; its ProductName is the useful model name.
        terminalType: f.ProductName || f.TerminalType || null,
        remoteAddress: session.remoteAddress,
        utcOffsetMinutes: this.opts.defaultUtcOffsetMinutes,
      });
      this.log.info({ serial, status: device.status }, "new device discovered");
      this.emit("device:discovered", device);
    }
    if (device.status !== "approved") return reject(`device is ${device.status}`);
    if (!ipAllowed(device.allowedIps, session.remoteAddress)) return reject("address not in allowlist");

    if (device.commPassword) {
      // P205 firmware sends its serial number as CloudId instead of the comm password.
      const cloudId = f.CloudId ?? "";
      if (!sameSecret(cloudId, device.commPassword) && cloudId !== serial) return reject("wrong CloudId");
    }

    const token = randomUUID();
    await this.opts.store.setTokenHash(device.id, hashToken(token));
    device.tokenHash = hashToken(token);
    session.device = device;
    session.state = "registered";
    session.send({ Response: "Register", DeviceSerialNo: serial, Token: token, Result: "OK" });
    this.log.info({ serial, cloudId: f.CloudId === serial ? "<serial>" : f.CloudId ? "<set>" : "<empty>" }, "device registered");
  }

  private async handleLogin(session: DeviceSession, f: XmlFields): Promise<void> {
    const serial = (f.DeviceSerialNo ?? "").trim();
    const token = f.Token ?? "";
    const device = (await this.opts.store.findDevice(serial)) ?? null;

    let via: string | null = null;
    if (device && device.status === "approved" && token && ipAllowed(device.allowedIps, session.remoteAddress)) {
      if (device.tokenHash && sameSecret(hashToken(token), device.tokenHash)) via = "issued token";
      else if (device.commPassword && sameSecret(token, device.commPassword)) via = "communication password";
      else if (device.allowSerialAsToken && token === serial) via = "serial (quirk enabled)";
    }

    if (!device || !via) {
      this.log.warn({ serial, known: Boolean(device), status: device?.status }, "login refused");
      session.send({ Response: "Login", DeviceSerialNo: serial, Result: "Fail" });
      session.close("login refused");
      return;
    }

    const previous = this.sessions.get(serial);
    if (previous && previous !== session) previous.close("replaced by a newer connection");

    session.device = device;
    session.state = "online";
    this.sessions.set(serial, session);
    session.send({ Response: "Login", DeviceSerialNo: serial, Result: "OK" });
    await this.opts.store.markSeen(device.id, { at: new Date(), remoteAddress: session.remoteAddress });
    this.log.info({ serial, via }, "device online");
    this.emit("device:online", device);
  }

  private async handleEvent(session: DeviceSession, device: DeviceRecord, f: XmlFields): Promise<void> {
    const event = f.Event!;
    // A real P205 states its time zone in each log (UtcTimezoneMinutes); prefer that to our setting.
    const stated = toInt(f.UtcTimezoneMinutes);
    const clock = { utcOffsetMinutes: stated !== null && Math.abs(stated) <= 14 * 60 ? stated : device.utcOffsetMinutes };

    switch (event) {
      case "KeepAlive": {
        await this.opts.store.markSeen(device.id, { at: new Date(), deviceTime: f.DevTime });
        session.send({
          Response: "KeepAlive",
          Result: "OK",
          DevTime: f.DevTime,
          ServerTime: formatDeviceTime(new Date(), clock),
        });
        return;
      }

      case "TimeLog":
      case "TimeLog_v2": {
        const rawTime = f.Time ?? "";
        let result: "OK" | "Fail" = "OK";
        try {
          const punch = punchFromFields(device.id, f, clock);
          if (!punch.punchedAt) this.log.warn({ serial: device.serial, rawTime }, "unparseable punch time, stored raw");
          const saved = await this.opts.store.savePunch(punch);
          if (saved.inserted && saved.id !== null) {
            const { photo: _photo, ...stored } = punch;
            const userName = await this.opts.store.findUserName(device.id, punch.deviceUserId).catch(() => null);
            this.emit("punch", {
              ...stored,
              id: saved.id,
              hasPhoto: punch.photo !== null,
              receivedAt: new Date(),
              userName,
              deviceSerial: device.serial,
            });
            this.log.info({ serial: device.serial, user: punch.deviceUserId, at: punch.punchedAt, mode: punch.verifyMode }, "punch");
          } else {
            this.log.info({ serial: device.serial, logId: punch.deviceLogId }, "duplicate punch re-sent by device; acked");
          }
        } catch (err) {
          // Answer Fail so the device keeps the log and sends it again later.
          result = "Fail";
          this.log.error({ err, serial: device.serial, logId: f.LogID }, "could not store punch");
        }
        session.send({ Response: event, TransID: event === "TimeLog_v2" ? f.TransID ?? "" : undefined, Result: result });
        return;
      }

      case "AdminLog":
      case "AdminLog_v2": {
        let result: "OK" | "Fail" = "OK";
        try {
          await this.opts.store.saveAdminLog({
            deviceId: device.id,
            deviceLogId: toInt(f.LogID),
            adminUserId: f.AdminID || null,
            targetUserId: f.UserID || null,
            action: f.Action || "Unknown",
            stat: toInt(f.Stat),
            loggedAt: parseDeviceTime(f.Time, clock),
            rawTime: f.Time ?? "",
          });
        } catch (err) {
          result = "Fail";
          this.log.error({ err, serial: device.serial }, "could not store admin log");
        }
        session.send({ Response: event, TransID: event === "AdminLog_v2" ? f.TransID ?? "" : undefined, Result: result });
        return;
      }

      default:
        this.log.warn({ serial: device.serial, event }, "unknown device event (not acknowledged)");
    }
  }

  private closeIdle(): void {
    const cutoff = Date.now() - this.opts.idleTimeoutMs;
    for (const session of this.allConnections) {
      if (session.lastMessageAt < cutoff) {
        this.log.info({ serial: session.serial }, "closing idle device connection");
        session.close("idle timeout");
      }
    }
  }
}
