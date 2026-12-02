import { WebSocket } from "ws";
import type { Logger } from "pino";
import { buildMessage, type OutgoingFields, type XmlFields } from "@opentipsoi/protocol";
import type { DeviceRecord } from "./store.js";

export type CommandErrorCode = "timeout" | "disconnected" | "device_failed";

export class CommandError extends Error {
  override name = "CommandError";
  constructor(
    message: string,
    readonly code: CommandErrorCode,
    readonly reply?: XmlFields,
  ) {
    super(message);
  }
}

/**
 * Reply names that differ from the request name. The spec shows SetFaceData
 * answering with "SetFingerData"; keep the list here so the quirk is visible.
 */
const REPLY_ALIASES: Record<string, string[]> = {
  SetFaceData: ["SetFaceData", "SetFingerData"],
};

/** Commands whose reply is about a different user than the one named in the request. */
const REPLY_IS_ANOTHER_USER = new Set(["GetNextUserDataExt"]);

interface PendingCommand {
  name: string;
  /** Diagnostic commands accept whatever reply comes next. */
  acceptAny: boolean;
  userId: string | undefined;
  resolve: (reply: XmlFields) => void;
  reject: (err: CommandError) => void;
  timer: NodeJS.Timeout;
}

export type SessionState = "connected" | "registered" | "online" | "closed";

/**
 * One WebSocket connection from one device.
 *
 * The protocol has no request ids, so a reply can only be matched to the command
 * that caused it if a single command is in flight. Commands are therefore queued
 * and sent strictly one at a time.
 */
export class DeviceSession {
  state: SessionState = "connected";
  device: DeviceRecord | null = null;
  readonly connectedAt = new Date();
  lastMessageAt = Date.now();

  private commandQueue: Promise<unknown> = Promise.resolve();
  private pending: PendingCommand | null = null;

  constructor(
    readonly socket: WebSocket,
    readonly remoteAddress: string,
    private readonly log: Logger,
  ) {}

  get serial(): string | null {
    return this.device?.serial ?? null;
  }

  send(fields: OutgoingFields): void {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    const message = buildMessage(fields);
    this.log.trace({ message }, "device <- server");
    this.socket.send(message);
  }

  /**
   * Send a server command and wait for its reply. A device reply with
   * <Result>Fail</Result> rejects with code "device_failed".
   */
  request(name: string, fields: OutgoingFields = {}, timeoutMs = 15_000, opts: { acceptAny?: boolean; allowFail?: boolean } = {}): Promise<XmlFields> {
    const run = () =>
      new Promise<XmlFields>((resolve, reject) => {
        if (this.state !== "online" || this.socket.readyState !== WebSocket.OPEN) {
          reject(new CommandError(`device is not online (${name})`, "disconnected"));
          return;
        }
        const timer = setTimeout(() => {
          if (this.pending?.timer === timer) this.pending = null;
          reject(new CommandError(`${name} timed out after ${timeoutMs}ms`, "timeout"));
        }, timeoutMs);
        const userId =
          fields.UserID === undefined || fields.UserID === null || REPLY_IS_ANOTHER_USER.has(name) ? undefined : String(fields.UserID);
        this.pending = { name, acceptAny: opts.acceptAny ?? false, userId, resolve, reject, timer };
        this.send({ Request: name, ...fields });
      }).then((reply) => {
        if (!opts.allowFail && reply.Result !== undefined && reply.Result.toLowerCase() !== "ok") {
          throw new CommandError(`${name} failed on device: ${reply.Result}${reply.Error ? ` (${reply.Error})` : ""}`, "device_failed", reply);
        }
        return reply;
      });

    const result = this.commandQueue.then(run, run);
    this.commandQueue = result.catch(() => undefined);
    return result;
  }

  /** Route a <Response> from the device to the waiting command. */
  handleReply(reply: XmlFields): void {
    const pending = this.pending;
    const name = reply.Response ?? "";
    if (!pending) {
      this.log.warn({ response: name }, "reply with no command waiting (late reply after a timeout?) - dropped");
      return;
    }
    const accepted = REPLY_ALIASES[pending.name] ?? [pending.name];
    const sameUser = pending.userId === undefined || reply.UserID === undefined || reply.UserID === pending.userId;
    if (!pending.acceptAny && (!accepted.includes(name) || !sameUser)) {
      this.log.warn(
        { expected: pending.name, got: name, expectedUser: pending.userId, gotUser: reply.UserID },
        "reply does not match the command in flight - dropped",
      );
      return;
    }
    clearTimeout(pending.timer);
    this.pending = null;
    pending.resolve(reply);
  }

  close(reason: string): void {
    if (this.state === "closed") return;
    this.state = "closed";
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(new CommandError(`connection closed: ${reason}`, "disconnected"));
      this.pending = null;
    }
    if (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING) {
      this.socket.close(1000, reason.slice(0, 120));
    }
  }
}
