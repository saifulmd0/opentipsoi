import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, type DailyAttendance, type Punch } from "../api";
import { useAuth } from "../auth";
import { usePendingCorrections, useReloadOnPunch, useTimeAgo } from "../components/attendance";
import { usePendingLeave } from "./Leave";
import { DeviceStatus, ErrorNotice, useDevices, useTick } from "../components/common";
import { Glance, useOverview, useOverviewAttention } from "../components/Glance";
import { Terminal } from "../components/Terminal";
import { dayKey, dayRange, deviceName, formatDate, formatTime, IN_STATUSES, longDay } from "../format";
import { useT } from "../i18n";
import { useLive } from "../live";

export function Today() {
  const t = useT();
  const timeAgo = useTimeAgo();
  const now = useTick();
  const today = dayKey(new Date(now));
  const { devices, error: devicesError } = useDevices();
  const [punches, setPunches] = useState<Punch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [freshId, setFreshId] = useState<number | null>(null);
  const [attendance, setAttendance] = useState<DailyAttendance | null>(null);
  const { can } = useAuth();
  const pendingCorrections = usePendingCorrections();
  const pendingLeave = usePendingLeave();
  const overview = useOverview();
  const overviewAttention = useOverviewAttention(overview);

  const loadAttendance = useCallback(() => {
    api<DailyAttendance>(`/api/attendance/day?date=${today}`)
      .then(setAttendance)
      .catch(() => undefined);
  }, [today]);
  useEffect(loadAttendance, [loadAttendance]);
  useReloadOnPunch(loadAttendance);

  const load = useCallback(() => {
    const { from, to } = dayRange(today);
    api<Punch[]>(`/api/punches?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&limit=5000`)
      .then(setPunches)
      .catch((e: Error) => setError(e.message));
  }, [today]);
  useEffect(load, [load]);

  useLive((event) => {
    if (event.type === "users") load(); // names may have arrived
    if (event.type !== "punch" || !event.punch.punchedAt) return;
    if (dayKey(new Date(event.punch.punchedAt)) !== today) return;
    setPunches((list) => (list?.some((p) => p.id === event.punch.id) ? list : [event.punch, ...(list ?? [])]));
    setFreshId(event.punch.id);
  }, [today, load]);

  const summary = useMemo(() => {
    if (!punches) return null;
    const total = punches.length;
    const people = new Set(punches.map((p) => p.deviceUserId)).size;
    // With employees set up, attendance decides who is in: an odd number of punches today.
    if (attendance && attendance.rows.length > 0) {
      const inNow = attendance.rows
        .filter((r) => r.day.stillIn)
        .map((r) => ({ key: String(r.employee.id), name: r.employee.nameEn, since: r.day.in, late: r.day.late }));
      return { present: inNow.length, inNow, people, total };
    }
    // Before that, fall back to the device's own label on each person's latest punch.
    const latest = new Map<string, Punch>();
    for (const p of [...punches].reverse()) latest.set(`${p.deviceId}:${p.deviceUserId}`, p);
    const inNow = [...latest.values()]
      .filter((p) => IN_STATUSES.has(p.attendStatus))
      .map((p) => ({ key: `${p.deviceId}:${p.deviceUserId}`, name: p.userName || `ID ${p.deviceUserId}`, since: p.punchedAt, late: false }));
    return { present: inNow.length, inNow, people, total };
  }, [punches, attendance]);
  const counts = attendance && attendance.rows.length > 0 ? attendance.counts : null;

  const pending = devices?.filter((d) => d.status === "pending") ?? [];
  const approved = devices?.filter((d) => d.status === "approved") ?? [];
  const online = approved.filter((d) => d.online).length;

  const attention: { key: string; text: string; to: string; action: string }[] = [];
  if (pendingLeave > 0) attention.push({ key: "leave", text: pendingLeave === 1 ? t("A leave request is waiting for a decision") : t("{n} leave requests are waiting for a decision", { n: pendingLeave }), to: "/leave", action: t("Review") });
  if (pendingCorrections > 0 && can("owner", "admin"))
    attention.push({ key: "corr", text: pendingCorrections === 1 ? t("A hand-added punch needs approval") : t("{n} hand-added punches need approval", { n: pendingCorrections }), to: "/attendance/corrections", action: t("Review") });
  for (const d of pending) attention.push({ key: d.serial, text: t("A new device, {serial}, is asking to connect", { serial: d.serial }), to: `/devices/${encodeURIComponent(d.serial)}`, action: t("Approve") });
  for (const d of approved.filter((x) => !x.online)) attention.push({ key: `off-${d.serial}`, text: t("{name} is offline, last heard {ago}", { name: deviceName(d), ago: timeAgo(d.lastSeenAt, now) }), to: `/devices/${encodeURIComponent(d.serial)}`, action: t("Check") });
  if (counts && counts.missedPunch > 0) attention.push({ key: "missed", text: t(counts.missedPunch === 1 ? "{n} person has a missed punch today" : "{n} people have a missed punch today", { n: counts.missedPunch }), to: "/attendance?status=missed", action: t("See who") });
  attention.push(...overviewAttention);

  const tiles = counts
    ? [
        { key: "present", label: "Present", value: counts.present, to: "/attendance?status=present", tone: "" },
        { key: "late", label: "Late", value: counts.late, to: "/attendance?status=late", tone: counts.late ? "warn" : "" },
        { key: "not_in", label: "Not in yet", value: counts.notInYet, to: "/attendance?status=not_in", tone: "" },
        { key: "absent", label: "Absent", value: counts.absent, to: "/attendance?status=absent", tone: counts.absent ? "bad" : "" },
        { key: "leave", label: "On leave", value: counts.onLeave, to: "/attendance?status=leave", tone: "" },
      ]
    : [];
  const serverHint = t("On the Tipsoi device, open the network settings and set the server address to {address}. It will appear here within a few seconds.").split("{address}");

  return (
    <>
      <section className="hero" aria-label={t("Today")}>
        <div className="hero-text">
          <p className="hero-date">{longDay(today)}</p>
          <h1>
            {!summary
              ? t("Today")
              : summary.present === 0
                ? t("No one is in right now")
                : t(summary.present === 1 ? "{n} person is in right now" : "{n} people are in right now", { n: summary.present })}
          </h1>
          {summary && (
            <p>
              {summary.total === 0
                ? t("No punches yet today.")
                : t(
                    summary.total === 1
                      ? summary.people === 1
                        ? "{n} punch today from {people} person."
                        : "{n} punch today from {people} people."
                      : summary.people === 1
                        ? "{n} punches today from {people} person."
                        : "{n} punches today from {people} people.",
                    { n: summary.total, people: summary.people },
                  )}{" "}
              {devices && approved.length > 0 && t(approved.length === 1 ? "{online} of {total} device is online." : "{online} of {total} devices are online.", { online, total: approved.length })}
            </p>
          )}
        </div>
        {tiles.length > 0 && (
          <ul className="hero-stats" aria-label={t("Attendance today")}>
            {tiles.map((tile) => (
              <li key={tile.key} className={tile.tone || undefined}>
                <Link to={tile.to}>
                  <strong>{tile.value}</strong>
                  <span>{t(tile.label)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      <ErrorNotice message={error ?? devicesError} />

      <div className="today">
        <div className="today-device">
          <Terminal punches={(punches ?? []).slice(0, 6)} dateLabel={formatDate(new Date(now).toISOString())} freshId={freshId} />
          <section className="panel">
            <div className="section-head">
              <h2>{t("Devices")}</h2>
              <Link to="/devices" className="small">
                {t("Manage devices")}
              </Link>
            </div>
            {devices && devices.length === 0 ? (
              <>
                <p>{t("No device has connected yet.")}</p>
                <p className="muted small" style={{ marginTop: "0.5rem" }}>
                  {serverHint[0]}
                  <code>ws://{window.location.hostname}:8088</code>
                  {serverHint[1]}
                </p>
              </>
            ) : (
              <ul className="device-list">
                {(devices ?? []).map((d) => (
                  <li key={d.serial}>
                    <Link to={`/devices/${encodeURIComponent(d.serial)}`}>{deviceName(d)}</Link>
                    <DeviceStatus device={d} />
                    <span className="muted small">{d.name ? d.serial : d.terminalType ?? t("Tipsoi device")}</span>
                    <span className="muted small">{t("Last heard {ago}", { ago: timeAgo(d.lastSeenAt, now) })}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="today-side">
          {overview && <Glance overview={overview} />}

          <section className="panel">
            <h2>{t("Needs your attention")}</h2>
            {attention.length === 0 ? (
              <p className="muted">{t("Nothing right now. Leave requests, unapproved punches and offline devices show up here.")}</p>
            ) : (
              <ul className="attention">
                {attention.map((a) => (
                  <li key={a.key}>
                    <span>{a.text}</span>
                    <Link className="button" to={a.to}>
                      {a.action}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {summary && summary.inNow.length > 0 && (
            <section className="panel">
              <h2>{t("In right now")}</h2>
              <ul className="in-now" aria-label={t("People in right now")}>
                {[...summary.inNow]
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map((p) => (
                    <li key={p.key}>
                      <span>{p.name}</span>
                      <span className={p.late ? "small warn-text" : "muted small"}>
                        {t(p.late ? "late, since {time}" : "since {time}", { time: formatTime(p.since) })}
                      </span>
                    </li>
                  ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
