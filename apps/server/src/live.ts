import { EventEmitter } from "node:events";
import type { Logger } from "pino";
import type { DeviceGateway } from "./devices/gateway.js";
import { syncDeviceUsers } from "./devices/sync.js";
import type { DeviceStore, StoredPunch } from "./devices/store.js";

/** Events pushed to open admin screens over Server-Sent Events. */
export type LiveEvent =
  | { type: "punch"; punch: StoredPunch & { deviceSerial: string } }
  /** An employee punched from their portal. */
  | { type: "portal_punch"; punch: { id: number; employeeId: number; employeeName: string; at: string; status: "pending" | "approved" | "rejected" } }
  /** Something in the device list changed: discovered, online, offline, settings. */
  | { type: "devices" }
  /** Our copy of a device's user list changed. */
  | { type: "users"; serial: string }
  /** Progress reading a device's stored log. */
  | { type: "history"; job: import("./devices/history.js").HistoryJob }
  /** Progress installing a new version of OpenTipsoi. */
  | { type: "update"; job: import("./updates/service.js").UpdateJob };

export class LiveEvents extends EventEmitter<{ event: [LiveEvent] }> {
  constructor() {
    super();
    this.setMaxListeners(200);
  }

  publish(event: LiveEvent): void {
    this.emit("event", event);
  }
}

/** Forward gateway activity to the live feed, and refresh a device's user list each time it comes online. */
export function wireLiveEvents(gateway: DeviceGateway, store: DeviceStore, live: LiveEvents, logger: Logger): void {
  gateway.on("punch", (punch) => live.publish({ type: "punch", punch }));
  gateway.on("device:discovered", () => live.publish({ type: "devices" }));
  gateway.on("device:offline", () => live.publish({ type: "devices" }));
  gateway.on("device:online", (device) => {
    live.publish({ type: "devices" });
    const session = gateway.getSession(device.serial);
    if (!session) return;
    syncDeviceUsers(session, store)
      .then((users) => {
        logger.info({ serial: device.serial, users: users.length }, "device users synced");
        live.publish({ type: "users", serial: device.serial });
      })
      .catch((err) => logger.warn({ err, serial: device.serial }, "could not sync device users"));
  });
}
