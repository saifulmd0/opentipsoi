/**
 * Read a device's stored attendance log back into OpenTipsoi: punches made before
 * the device was connected, or while the server was down.
 *
 * One log per request (about 0.3 s each on a P205), so a full device takes
 * minutes. It runs in the background, one device at a time, and can be stopped
 * and resumed from where it was. Punches already stored are recognised by their
 * LogID and time and counted as duplicates.
 */

import { formatDeviceTime } from "@opentipsoi/protocol";
import type { Logger } from "pino";
import { getLogPosition, readLog } from "./commands.js";
import type { DeviceGateway } from "./gateway.js";
import { punchFromFields, toInt } from "./punch.js";
import { CommandError } from "./session.js";
import type { DeviceStore } from "./store.js";

export interface HistoryJob {
  serial: string;
  state: "running" | "done" | "stopped" | "failed";
  /** Logs on the device when the job started. */
  deviceLogCount: number | null;
  /** Read only logs from this day on ("2026-01-01"), or everything. */
  from: string | null;
  read: number;
  saved: number;
  duplicates: number;
  /** The last LogID read: a stopped or failed job continues after it. */
  lastLogId: number | null;
  firstTime: string | null;
  lastTime: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export class HistoryImporter {
  private readonly jobs = new Map<string, HistoryJob>();
  private readonly stopRequested = new Set<string>();

  constructor(
    private readonly gateway: DeviceGateway,
    private readonly store: DeviceStore,
    private readonly logger: Logger,
    private readonly onProgress: (job: HistoryJob) => void = () => undefined,
  ) {}

  get(serial: string): HistoryJob | null {
    return this.jobs.get(serial) ?? null;
  }

  /** Start reading. `resume` continues after the previous job's last log. */
  start(serial: string, opts: { from?: string | null; resume?: boolean } = {}): HistoryJob {
    const previous = this.jobs.get(serial);
    if (previous?.state === "running") throw new Error("Already reading this device's history.");
    if (!this.gateway.getSession(serial)) throw new CommandError(`device ${serial} is not connected`, "disconnected");
    const resumeAfter = opts.resume && previous?.lastLogId !== null && previous?.lastLogId !== undefined ? previous.lastLogId : null;
    const job: HistoryJob = {
      serial,
      state: "running",
      deviceLogCount: null,
      from: opts.resume ? (previous?.from ?? null) : (opts.from ?? null),
      read: opts.resume ? (previous?.read ?? 0) : 0,
      saved: opts.resume ? (previous?.saved ?? 0) : 0,
      duplicates: opts.resume ? (previous?.duplicates ?? 0) : 0,
      lastLogId: resumeAfter,
      firstTime: opts.resume ? (previous?.firstTime ?? null) : null,
      lastTime: opts.resume ? (previous?.lastTime ?? null) : null,
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.jobs.set(serial, job);
    this.stopRequested.delete(serial);
    void this.run(job, resumeAfter);
    return job;
  }

  stop(serial: string) {
    if (this.jobs.get(serial)?.state === "running") this.stopRequested.add(serial);
  }

  private async run(job: HistoryJob, resumeAfter: number | null) {
    const log = this.logger.child({ serial: job.serial, task: "history" });
    let lastReport = 0;
    const report = (force = false) => {
      if (force || job.read - lastReport >= 20) {
        lastReport = job.read;
        this.onProgress({ ...job });
      }
    };
    try {
      const device = await this.store.findDevice(job.serial);
      if (!device) throw new Error("Device not found.");
      const session = () => {
        const s = this.gateway.getSession(job.serial);
        if (!s) throw new CommandError(`device ${job.serial} went offline`, "disconnected");
        return s;
      };
      const pos = await getLogPosition(session());
      job.deviceLogCount = pos.logCount;
      report(true);
      const clock = { utcOffsetMinutes: device.utcOffsetMinutes };
      const startPos = toInt(pos.raw.StartPos) ?? 0;

      let entry =
        resumeAfter !== null
          ? await readLog(session(), { first: false, beginLogPos: resumeAfter + 1 })
          : await readLog(session(), {
              first: true,
              beginLogPos: startPos,
              startTime: job.from ? formatDeviceTime(new Date(`${job.from}T00:00:00Z`), { utcOffsetMinutes: 0 }) : undefined,
            });
      // Some firmware may not filter by time: then read everything and skip older logs here.
      while (entry) {
        if (this.stopRequested.has(job.serial)) {
          job.state = "stopped";
          break;
        }
        const punch = punchFromFields(device.id, entry, { utcOffsetMinutes: toInt(entry.UtcTimezoneMinutes) ?? clock.utcOffsetMinutes });
        job.read++;
        job.lastLogId = punch.deviceLogId;
        const before = job.from && punch.punchedAt && punch.punchedAt.getTime() < Date.parse(`${job.from}T00:00:00Z`) - 14 * 3_600_000;
        if (!before && punch.deviceUserId) {
          const saved = await this.store.savePunch(punch);
          if (saved.inserted) job.saved++;
          else job.duplicates++;
          if (punch.punchedAt) {
            const iso = punch.punchedAt.toISOString();
            if (!job.firstTime || iso < job.firstTime) job.firstTime = iso;
            if (!job.lastTime || iso > job.lastTime) job.lastTime = iso;
          }
        }
        report();
        if (punch.deviceLogId === null) break;
        entry = await readLog(session(), { first: false, beginLogPos: punch.deviceLogId + 1 });
      }
      if (job.state === "running") job.state = "done";
      log.info({ read: job.read, saved: job.saved, duplicates: job.duplicates, state: job.state }, "history read");
    } catch (err) {
      job.state = "failed";
      job.error =
        err instanceof CommandError && err.code === "disconnected"
          ? "The device went offline. Continue when it is back; nothing read so far is lost."
          : err instanceof CommandError && err.code === "timeout"
            ? "The device stopped answering (is someone using its menu?). Continue to try again."
            : (err as Error).message;
      log.warn({ err, read: job.read }, "history read stopped");
    } finally {
      job.finishedAt = new Date().toISOString();
      this.stopRequested.delete(job.serial);
      report(true);
    }
  }
}
