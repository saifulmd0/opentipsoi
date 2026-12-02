import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { dateSpan, dayNumber, formatMoney, monthLabel, shortDay } from "../format";
import { useT } from "../i18n";
import { useTimeAgo } from "./attendance";

type Person = { id: number; nameEn: string; nameBn: string | null };

/** GET /api/overview: the whole system in a few numbers. */
export interface Overview {
  today: string;
  people: {
    active: number;
    joinedThisMonth: number;
    leftThisMonth: number;
    notOnDevice: number;
    notEnrolled: number;
    unlinkedDeviceUsers: number;
    probationEnding: (Person & { date: string })[];
    birthdays: (Person & { inDays: number })[];
  };
  attendance: {
    from: string;
    to: string;
    month: string;
    scheduled: number;
    present: number;
    late: number;
    absent: number;
    leave: number;
    missedPunch: number;
    overtimeMinutes: number;
    rate: number | null;
  };
  leave: {
    pending: number;
    upcoming: (Person & { id: number; employeeId: number; type: string; code: string; from: string; to: string; days: number })[];
  };
  holidays: { date: string; name: string }[];
  payroll: {
    latest: { id: number; month: string; status: "draft" | "final"; people: number; net: number } | null;
    lastMonth: string;
    lastMonthStatus: "none" | "draft" | "final";
  } | null;
  system: {
    version: string;
    updateAvailable: string | null;
    lastBackupAt: string | null;
    nightlyBackups: boolean;
    emailAlerts: boolean;
    smsAlerts: boolean;
  } | null;
}

/** Loads the overview, and again every five minutes. */
export function useOverview() {
  const [overview, setOverview] = useState<Overview | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      api<Overview>("/api/overview")
        .then((o) => alive && setOverview(o))
        .catch(() => undefined);
    void load();
    const timer = setInterval(load, 5 * 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return overview;
}

const daysFrom = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** "today", "tomorrow" or "in 5 days". */
function useWhen() {
  const t = useT();
  return (n: number) => (n <= 0 ? t("today") : n === 1 ? t("tomorrow") : t("in {n} days", { n }));
}

/**
 * "At a glance": staff, this month's attendance, leave, holidays, payroll and the
 * system on one strip, each column with one figure and a few short lines.
 */
export function Glance({ overview }: { overview: Overview }) {
  const t = useT();
  const when = useWhen();
  const timeAgo = useTimeAgo();
  const { people, attendance: a, leave, holidays, payroll, system } = overview;
  const thisMonth = a.month === overview.today.slice(0, 7);

  return (
    <section className="glance" aria-labelledby="glance-title">
      <h2 id="glance-title" className="glance-title">
        {t("At a glance")}
      </h2>
      <div className="glance-grid" data-count={4 + (payroll ? 1 : 0) + (system ? 1 : 0)}>
        <article>
          <h3>
            <Link to="/employees">{t("Employees")}</Link>
          </h3>
          <p className="glance-figure">
            <strong>{people.active}</strong> <span>{t("active")}</span>
          </p>
          <ul>
            {people.joinedThisMonth > 0 && <li>{t("{n} joined this month", { n: people.joinedThisMonth })}</li>}
            {people.leftThisMonth > 0 && <li>{t("{n} left this month", { n: people.leftThisMonth })}</li>}
            {people.notOnDevice > 0 && <li className="warn-text">{t("{n} not on any device", { n: people.notOnDevice })}</li>}
            {people.notEnrolled > 0 && <li className="warn-text">{t("{n} without finger, face or card", { n: people.notEnrolled })}</li>}
            {people.birthdays.map((b) => (
              <li key={`b${b.id}`}>{t("Birthday: {name}, {when}", { name: b.nameEn, when: when(b.inDays) })}</li>
            ))}
            {people.probationEnding.map((p) => (
              <li key={`p${p.id}`}>{t("Probation ends: {name}, {date}", { name: p.nameEn, date: shortDay(p.date) })}</li>
            ))}
            {people.joinedThisMonth + people.leftThisMonth + people.notOnDevice + people.notEnrolled + people.birthdays.length + people.probationEnding.length === 0 && (
              <li className="muted">{t("Everyone can punch on a device.")}</li>
            )}
          </ul>
        </article>

        <article>
          <h3>
            <Link to={`/attendance/month?month=${a.month}`}>{thisMonth ? t("This month") : monthLabel(a.month)}</Link>
          </h3>
          {a.rate === null ? (
            <p className="glance-figure">
              <span>{t("No working days yet")}</span>
            </p>
          ) : (
            <p className="glance-figure">
              <strong>{a.rate}%</strong> <span>{t("attendance")}</span>
            </p>
          )}
          <ul>
            <li className="muted">{t("Finished days up to {date}", { date: shortDay(a.to) })}</li>
            <li className={a.late ? "warn-text" : undefined}>{t(a.late === 1 ? "{n} late arrival" : "{n} late arrivals", { n: a.late })}</li>
            <li className={a.absent ? "bad-text" : undefined}>{t(a.absent === 1 ? "{n} day absent" : "{n} days absent", { n: dayNumber(a.absent) })}</li>
            {a.missedPunch > 0 && <li className="warn-text">{t(a.missedPunch === 1 ? "{n} missed punch" : "{n} missed punches", { n: a.missedPunch })}</li>}
            {a.overtimeMinutes > 0 && <li>{t("{h} h overtime", { h: Math.round(a.overtimeMinutes / 6) / 10 })}</li>}
          </ul>
        </article>

        <article>
          <h3>
            <Link to="/leave">{t("Leave")}</Link>
          </h3>
          <p className="glance-figure">
            <strong>{leave.pending}</strong> <span>{t("waiting for a decision")}</span>
          </p>
          {leave.upcoming.length === 0 ? (
            <p className="muted small">{t("No one is on leave in the next two weeks.")}</p>
          ) : (
            <ul>
              {leave.upcoming.map((l) => (
                <li key={l.id}>
                  <span className="glance-name">{l.nameEn}</span> <span className="muted">{dateSpan(l.from, l.to)}, {l.code}</span>
                </li>
              ))}
            </ul>
          )}
        </article>

        <article>
          <h3>
            <Link to="/schedules/holidays">{t("Holidays")}</Link>
          </h3>
          {holidays.length === 0 ? (
            <p className="muted small">{t("No holiday in the next 60 days.")}</p>
          ) : (
            <>
              <p className="glance-figure">
                <strong>{shortDay(holidays[0]!.date)}</strong>
              </p>
              <ul>
                {holidays.map((h) => (
                  <li key={h.date}>
                    <span className="glance-name">{h.name}</span> <span className="muted">{when(daysFrom(overview.today, h.date))}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </article>

        {payroll && (
          <article>
            <h3>
              <Link to="/payroll">{t("Payroll")}</Link>
            </h3>
            {payroll.latest ? (
              <>
                <p className="glance-figure">
                  <strong>৳{formatMoney(payroll.latest.net)}</strong>
                </p>
                <ul>
                  <li>
                    {t("{month}, {n} people", { month: monthLabel(payroll.latest.month), n: payroll.latest.people })}
                  </li>
                  <li className={payroll.latest.status === "final" ? "ok-text" : "warn-text"}>{payroll.latest.status === "final" ? t("Final") : t("Draft, not final yet")}</li>
                </ul>
              </>
            ) : (
              <p className="muted small">{t("No payroll yet")}</p>
            )}
          </article>
        )}

        {system && (
          <article>
            <h3>
              <Link to="/settings">{t("System")}</Link>
            </h3>
            <p className="glance-figure">
              <strong>v{system.version}</strong>
            </p>
            <ul>
              <li className={system.updateAvailable ? "warn-text" : "ok-text"}>
                {system.updateAvailable ? t("Version {v} is ready to install", { v: system.updateAvailable }) : t("Up to date")}
              </li>
              <li className={system.lastBackupAt ? undefined : "warn-text"}>
                {system.lastBackupAt ? t("Last backup {ago}", { ago: timeAgo(system.lastBackupAt, Date.now()) }) : t("No backup yet")}
              </li>
              <li className="muted">{system.nightlyBackups ? t("Nightly backups on") : t("Nightly backups off")}</li>
              <li className="muted">
                {t("Email alerts {state}", { state: system.emailAlerts ? t("on") : t("off") })}, {t("SMS {state}", { state: system.smsAlerts ? t("on") : t("off") })}
              </li>
            </ul>
          </article>
        )}
      </div>
    </section>
  );
}

/** Things from the overview that someone should act on, for "Needs your attention". */
export function useOverviewAttention(overview: Overview | null) {
  const t = useT();
  const out: { key: string; text: string; to: string; action: string }[] = [];
  if (!overview) return out;
  const { people, payroll, system } = overview;
  if (people.notEnrolled > 0)
    out.push({ key: "enrol", text: t(people.notEnrolled === 1 ? "{n} employee cannot punch yet: no finger, face or card" : "{n} employees cannot punch yet: no finger, face or card", { n: people.notEnrolled }), to: "/employees", action: t("Open") });
  if (people.unlinkedDeviceUsers > 0)
    out.push({ key: "unlinked", text: t(people.unlinkedDeviceUsers === 1 ? "{n} person on a device is not an employee yet" : "{n} people on devices are not employees yet", { n: people.unlinkedDeviceUsers }), to: "/devices", action: t("Open") });
  // Only once payroll is in use: a company that never runs it is not nagged.
  if (payroll?.latest && payroll.lastMonthStatus !== "final")
    out.push({
      key: "payroll",
      text: payroll.lastMonthStatus === "none" ? t("{month} payroll has not been started", { month: monthLabel(payroll.lastMonth) }) : t("{month} payroll is not final yet", { month: monthLabel(payroll.lastMonth) }),
      to: "/payroll",
      action: t("Open"),
    });
  if (system?.updateAvailable) out.push({ key: "update", text: t("OpenTipsoi {v} is ready to install", { v: system.updateAvailable }), to: "/settings", action: t("Open") });
  return out;
}
