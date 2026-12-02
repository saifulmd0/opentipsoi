/**
 * Device timestamps look like `2013-05-06-T11:09:30Z` in the spec. A real P205
 * (firmware M80 v3.16.1340) sends them without zero padding: `2026-12-1-T20:58:45Z`.
 *
 * Despite the trailing Z, the P205 sends its local wall-clock time (confirmed on
 * 2026-12-01: 20:58Z arrived at 14:58 UTC). Every device therefore carries its own
 * offset: 360 for Bangladesh time, 0 for a device that really sends UTC.
 */
export interface DeviceClock {
  /** Minutes east of UTC that the device's clock actually runs in. */
  utcOffsetMinutes: number;
}

const DEVICE_TIME = /^(\d{4})-(\d{1,2})-(\d{1,2})-?T(\d{1,2}):(\d{1,2}):(\d{1,2})Z?$/;

export function parseDeviceTime(raw: string | undefined, clock: DeviceClock): Date | null {
  const match = DEVICE_TIME.exec((raw ?? "").trim());
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [
    number, number, number, number, number, number,
  ];
  const wall = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    wall.getUTCFullYear() !== year ||
    wall.getUTCMonth() !== month - 1 ||
    wall.getUTCDate() !== day ||
    hour > 23 || minute > 59 || second > 59
  ) {
    return null;
  }
  return new Date(wall.getTime() - clock.utcOffsetMinutes * 60_000);
}

export function formatDeviceTime(date: Date, clock: DeviceClock): string {
  const wall = new Date(date.getTime() + clock.utcOffsetMinutes * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${wall.getUTCFullYear()}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}` +
    `-T${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}:${pad(wall.getUTCSeconds())}Z`
  );
}
