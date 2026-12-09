import { useCallback, useEffect, useMemo, useState } from "react";
import { downloadXlsx } from "../xlsx";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, type AttendanceDay, type DailyAttendance, type JobCard, type MonthlyAttendance } from "../api";
import { AttendanceNav, DayBadge, LiveWorked, PunchTimes, punchesText, ScopeFilters, useReloadOnPunch } from "../components/attendance";
import { ErrorNotice, useOrg, Avatar } from "../components/common";
import {
  addDaysKey,
  addMonths,
  DAY_STATUS,
  dayKey,
  decimalHours,
  formatMinutes,
  formatTime,
  longDay,
  monthLabel,
  shortDay,
  timeCell,
} from "../format";
import { useAuth } from "../auth";
import { useT } from "../i18n";

/** Which rows a status filter keeps. */
const FILTERS: { key: string; label: string; test: (d: AttendanceDay) => boolean }[] = [
  { key: "all", label: "Everyone", test: () => true },
  { key: "present", label: "Present", test: (d) => d.status === "present" || d.status === "late" || d.status === "half_day" },
  { key: "late", label: "Late", test: (d) => d.late },
  { key: "absent", label: "Absent", test: (d) => d.status === "absent" },
  { key: "not_in", label: "Not in yet", test: (d) => d.status === "not_in_yet" || d.status === "upcoming" },
  { key: "leave", label: "On leave", test: (d) => d.status === "leave" || !!d.leave },
  { key: "missed", label: "Missed punch", test: (d) => d.missedPunch },
  { key: "early", label: "Left early", test: (d) => d.earlyLeave },
  { key: "off", label: "Off or holiday", test: (d) => d.status === "off" || d.status === "holiday" || d.status === "worked_off" },
];

function flagsText(d: AttendanceDay): string {
  const notes: string[] = [];
  if (d.missedPunch) notes.push(d.in ? "No out punch" : "No in punch");
  if (d.earlyLeave) notes.push("Left early");
  if (d.halfDay) notes.push("Half day");
  if (d.manual) notes.push("Hand-added punch");
  if (d.portal) notes.push("Punched from the portal");
  if (d.rostered) notes.push("Roster change");
  if (d.leave) notes.push(`${d.leave.half ? "Half day " : ""}${d.leave.name}`);
  return notes.join("; ");
}

const scopeParams = (branchId: string, departmentId: string) => {
  const p = new URLSearchParams();
  if (branchId) p.set("branchId", branchId);
  if (departmentId) p.set("departmentId", departmentId);
  return p;
};

/* ------------------------------------------------------------------ */
/* Daily                                                                */
/* ------------------------------------------------------------------ */

export function DailyAttendancePage() {
  const t = useT();
  const navigate = useNavigate();
  const { org } = useOrg();
  const [params, setParams] = useSearchParams();
  const today = dayKey(new Date());
  const date = params.get("date") || today;
  const filter = params.get("status") || "all";
  const branchId = params.get("branchId") ?? "";
  const departmentId = params.get("departmentId") ?? "";
  const [search, setSearch] = useState("");
  const [data, setData] = useState<DailyAttendance | null>(null);
  const [error, setError] = useState<string | null>(null);

  const update = (next: Record<string, string | undefined>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParams(p, { replace: true });
  };

  const load = useCallback(() => {
    const p = scopeParams(branchId, departmentId);
    p.set("date", date);
    api<DailyAttendance>(`/api/attendance/day?${p}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [date, branchId, departmentId]);
  useEffect(load, [load]);
  useReloadOnPunch(load, date === today);

  const counts = useMemo(() => new Map(FILTERS.map((f) => [f.key, data?.rows.filter((r) => f.test(r.day)).length ?? 0])), [data]);
  const shown = useMemo(() => {
    const test = FILTERS.find((f) => f.key === filter)?.test ?? (() => true);
    const q = search.trim().toLowerCase();
    return (data?.rows ?? []).filter(
      (r) =>
        test(r.day) &&
        (!q ||
          r.employee.nameEn.toLowerCase().includes(q) ||
          (r.employee.nameBn ?? "").includes(q) ||
          r.employee.code.toLowerCase().includes(q) ||
          r.employee.deviceUserId === q),
    );
  }, [data, filter, search]);

  function exportCsv() {
    downloadXlsx(`attendance-${date}.csv`, [
      ["Date", "Employee number", "Name", "Name (Bangla)", "Department", "Shift", "Status", "In", "Out", "Worked (hours)", "Away (hours)", "Late (minutes)", "Left early (minutes)", "Overtime (hours)", "Every punch", "Notes"],
      ...shown.map(({ employee: e, day: d }) => [
        date,
        e.code,
        e.nameEn,
        e.nameBn ?? "",
        e.department ?? "",
        d.kind === "work" ? d.shiftName : "",
        d.status === "holiday" && d.holidayName ? d.holidayName : (DAY_STATUS[d.status]?.label ?? d.status),
        timeCell(d.in),
        timeCell(d.out),
        decimalHours(d.workedMinutes),
        decimalHours(d.awayMinutes),
        d.lateMinutes,
        d.earlyLeaveMinutes,
        decimalHours(d.overtimeMinutes),
        punchesText(d),
        flagsText(d),
      ]),
    ]);
  }

  const month = date.slice(0, 7);
  return (
    <>
      <AttendanceNav />
      <div className="page-head">
        <div>
          <h1>{date === today ? t("Attendance today") : longDay(date)}</h1>
          <p>{t("Worked out from every punch and each person's shift. The device's own In and Out labels are not used.")}</p>
        </div>
        <div className="inline-row no-print">
          <button onClick={() => window.print()} disabled={!shown.length}>
            {t("Print")}
          </button>
          <button onClick={exportCsv} disabled={!shown.length}>
            {t("Download Excel")}
          </button>
        </div>
      </div>

      <div className="filters no-print">
        <div className="field">
          <label htmlFor="f-day">{t("Day")}</label>
          <div className="stepper">
            <button className="quiet" aria-label={t("Previous day")} onClick={() => update({ date: addDaysKey(date, -1) })}>
              ‹
            </button>
            <input id="f-day" type="date" value={date} onChange={(e) => e.target.value && update({ date: e.target.value })} />
            <button className="quiet" aria-label={t("Next day")} onClick={() => update({ date: addDaysKey(date, 1) })}>
              ›
            </button>
          </div>
        </div>
        <ScopeFilters org={org} branchId={branchId} departmentId={departmentId} onChange={update} />
        <div className="field">
          <label htmlFor="f-search">{t("Person")}</label>
          <input id="f-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("Name, number or device ID")} />
        </div>
      </div>

      <div className="chips no-print" role="group" aria-label={t("Show")}>
        {FILTERS.map((f) => (
          <button key={f.key} className="chip" aria-pressed={filter === f.key} onClick={() => update({ status: f.key === "all" ? undefined : f.key })}>
            {t(f.label)} <span className="chip-count">{counts.get(f.key) ?? 0}</span>
          </button>
        ))}
      </div>

      <ErrorNotice message={error} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("Name")}</th>
              <th>{t("Shift")}</th>
              <th className="num">{t("In")}</th>
              <th className="num">{t("Out")}</th>
              <th className="num">{t("Worked")}</th>
              <th className="num">{t("Away")}</th>
              <th className="num">{t("Late")}</th>
              <th className="num">{t("Overtime")}</th>
              <th>{t("Status")}</th>
              <th className="no-print">
                <span className="visually-hidden">{t("Actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data && shown.length === 0 && (
              <tr>
                <td colSpan={10} className="empty">
                  {data.rows.length === 0 ? (
                    <>
                      {t("No employees yet.")} <Link to="/employees">{t("Add them")}</Link> {t("or import them from a device.")}
                    </>
                  ) : (
                    t("No one matches this filter.")
                  )}
                </td>
              </tr>
            )}
            {shown.map(({ employee: e, day: d }) => (
              <tr key={e.id} className="clickable" onClick={() => navigate(`/attendance/employees/${e.id}?month=${month}`)}>
                <td>
                  <div className="person">
                    <Avatar name={e.nameEn} />
                    <div>
                      <Link className="row-link" to={`/attendance/employees/${e.id}?month=${month}`} onClick={(ev) => ev.stopPropagation()}>
                        {e.nameEn}
                      </Link>
                      <div className="muted small">
                        {e.code}
                        {e.nameBn && <span lang="bn"> {e.nameBn}</span>}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="muted small">{d.kind === "work" && (<>{d.shiftName} <span className="nowrap">{formatTime(d.expectedIn)}</span></>)}</td>
                <td className="num">
                  <PunchTimes day={d} side="in" />
                </td>
                <td className="num">
                  <PunchTimes day={d} side="out" />
                </td>
                <td className="num">
                  <LiveWorked day={d} />
                </td>
                <td className="num">{formatMinutes(d.awayMinutes)}</td>
                <td className="num">{formatMinutes(d.lateMinutes)}</td>
                <td className="num">{formatMinutes(d.overtimeMinutes)}</td>
                <td>
                  <DayBadge day={d} />
                </td>
                <td className="actions no-print">
                  {(d.status === "absent" || d.missedPunch) && (
                    <Link
                      className="small"
                      to={`/attendance/corrections?employeeId=${e.id}&date=${date}`}
                      onClick={(ev) => ev.stopPropagation()}
                    >
                      {t("Add a punch")}
                    </Link>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Monthly                                                              */
/* ------------------------------------------------------------------ */

export function MonthlyAttendancePage() {
  const tr = useT();
  const navigate = useNavigate();
  const { org } = useOrg();
  const [params, setParams] = useSearchParams();
  const month = params.get("month") || dayKey(new Date()).slice(0, 7);
  const branchId = params.get("branchId") ?? "";
  const departmentId = params.get("departmentId") ?? "";
  const [data, setData] = useState<MonthlyAttendance | null>(null);
  const [error, setError] = useState<string | null>(null);

  const update = (next: Record<string, string | undefined>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParams(p, { replace: true });
  };

  useEffect(() => {
    const p = scopeParams(branchId, departmentId);
    p.set("month", month);
    setData(null);
    api<MonthlyAttendance>(`/api/attendance/month?${p}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [month, branchId, departmentId]);

  function exportCsv() {
    if (!data) return;
    downloadXlsx(`attendance-${month}.csv`, [
      ["Month", "Employee number", "Name", "Name (Bangla)", "Department", "Working days", "Present", "Late", "Absent", "Leave (paid)", "Leave (unpaid)", "Half days", "Missed punches", "Left early", "Days off", "Holidays", "Worked days off", "Worked (hours)", "Away (hours)", "Overtime (hours)", "Late (minutes)"],
      ...data.rows.map(({ employee: e, totals: t }) => [
        month,
        e.code,
        e.nameEn,
        e.nameBn ?? "",
        e.department ?? "",
        t.scheduled,
        t.present,
        t.late,
        t.absent,
        t.paidLeave,
        t.unpaidLeave,
        t.halfDay,
        t.missedPunch,
        t.earlyLeave,
        t.off,
        t.holiday,
        t.workedOff,
        decimalHours(t.workedMinutes),
        decimalHours(t.awayMinutes),
        decimalHours(t.overtimeMinutes),
        t.lateMinutes,
      ]),
    ]);
  }

  const partial = data && data.today < data.to && data.today >= data.from;
  return (
    <>
      <AttendanceNav />
      <div className="page-head">
        <div>
          <h1>{monthLabel(month)}</h1>
          <p>
            {tr("Each person's month in one line.")} {partial && tr("Days still to come count as working days but not as absent.")}
          </p>
        </div>
        <div className="inline-row no-print">
          <button onClick={() => window.print()} disabled={!data?.rows.length}>
            {tr("Print")}
          </button>
          <button onClick={exportCsv} disabled={!data?.rows.length}>
            {tr("Download Excel")}
          </button>
        </div>
      </div>

      <div className="filters no-print">
        <div className="field">
          <label htmlFor="f-month">{tr("Month")}</label>
          <div className="stepper">
            <button className="quiet" aria-label={tr("Previous month")} onClick={() => update({ month: addMonths(month, -1) })}>
              ‹
            </button>
            <input id="f-month" type="month" value={month} onChange={(e) => e.target.value && update({ month: e.target.value })} />
            <button className="quiet" aria-label={tr("Next month")} onClick={() => update({ month: addMonths(month, 1) })}>
              ›
            </button>
          </div>
        </div>
        <ScopeFilters org={org} branchId={branchId} departmentId={departmentId} onChange={update} />
      </div>

      <ErrorNotice message={error} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{tr("Name")}</th>
              <th className="num">{tr("Working days")}</th>
              <th className="num">{tr("Present")}</th>
              <th className="num">{tr("Late")}</th>
              <th className="num">{tr("Absent")}</th>
              <th className="num">{tr("Leave")}</th>
              <th className="num">{tr("Half days")}</th>
              <th className="num">{tr("Missed punches")}</th>
              <th className="num">{tr("Worked")}</th>
              <th className="num">{tr("Overtime")}</th>
              <th className="num">{tr("Late total")}</th>
            </tr>
          </thead>
          <tbody>
            {!data && !error && (
              <tr>
                <td colSpan={11} className="empty">
                  {tr("Working out the month…")}
                </td>
              </tr>
            )}
            {data?.rows.length === 0 && (
              <tr>
                <td colSpan={11} className="empty">
                  {tr("No one worked here in {month}.", { month: monthLabel(month) })}
                </td>
              </tr>
            )}
            {data?.rows.map(({ employee: e, totals: t }) => (
              <tr key={e.id} className="clickable" onClick={() => navigate(`/attendance/employees/${e.id}?month=${month}`)}>
                <td>
                  <div className="person">
                    <Avatar name={e.nameEn} />
                    <div>
                      <Link className="row-link" to={`/attendance/employees/${e.id}?month=${month}`} onClick={(ev) => ev.stopPropagation()}>
                        {e.nameEn}
                      </Link>
                      <div className="muted small">
                        {e.code}
                        {e.department && `, ${e.department}`}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="num">{t.scheduled}</td>
                <td className="num">{t.present}</td>
                <td className={`num${t.late ? " warn-text" : ""}`}>{t.late || ""}</td>
                <td className={`num${t.absent ? " bad-text" : ""}`}>{t.absent || ""}</td>
                <td className="num" title={t.unpaidLeave ? tr("{n} unpaid", { n: t.unpaidLeave }) : undefined}>
                  {t.leave || ""}
                </td>
                <td className="num">{t.halfDay || ""}</td>
                <td className={`num${t.missedPunch ? " warn-text" : ""}`}>{t.missedPunch || ""}</td>
                <td className="num">{formatMinutes(t.workedMinutes)}</td>
                <td className="num">{formatMinutes(t.overtimeMinutes)}</td>
                <td className="num">{formatMinutes(t.lateMinutes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Job card: one person's month                                         */
/* ------------------------------------------------------------------ */

export function JobCardPage() {
  const tr = useT();
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const { status } = useAuth();
  const today = dayKey(new Date());
  const month = params.get("month") || today.slice(0, 7);
  const [card, setCard] = useState<JobCard | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<JobCard>(`/api/attendance/employees/${id}?month=${month}`)
      .then((c) => {
        setCard(c);
        setError(null);
      })
      .catch((e: Error) => {
        setCard(null);
        setError(e.message);
      });
  }, [id, month]);
  useEffect(load, [load]);
  useReloadOnPunch(load, month === today.slice(0, 7));

  const setMonth = (m: string) => setParams({ month: m }, { replace: true });
  const e = card?.employee;
  const t = card?.totals;

  function exportCsv() {
    if (!card) return;
    downloadXlsx(`job-card-${card.employee.code}-${month}.csv`, [
      ["Date", "Day", "Shift", "Status", "In", "Out", "Worked (hours)", "Away (hours)", "Late (minutes)", "Left early (minutes)", "Overtime (hours)", "Every punch", "Notes"],
      ...card.days.map((d) => [
        d.date,
        // Exports stay in English whatever the interface language.
        new Date(`${d.date}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" }),
        d.kind === "work" ? d.shiftName : "",
        d.status === "holiday" && d.holidayName ? d.holidayName : (DAY_STATUS[d.status]?.label ?? d.status),
        timeCell(d.in),
        timeCell(d.out),
        decimalHours(d.workedMinutes),
        decimalHours(d.awayMinutes),
        d.lateMinutes,
        d.earlyLeaveMinutes,
        decimalHours(d.overtimeMinutes),
        punchesText(d),
        flagsText(d),
      ]),
    ]);
  }

  return (
    <>
      <p className="small no-print" style={{ marginBottom: "0.75rem" }}>
        <Link to={`/attendance/month?month=${month}`}>{tr("Monthly attendance")}</Link>
        {e && (
          <>
            {" "}
            <span className="muted">/</span> <Link to={`/employees/${e.id}`}>{tr("Employee details")}</Link>
          </>
        )}
      </p>
      <div className="page-head">
        <div>
          <p className="print-only small">{tr("{company}, job card", { company: status.company.name })}</p>
          <h1>{e?.nameEn ?? tr("Job card")}</h1>
          {e && (
            <p>
              {[e.code, e.designation, e.department, e.branch].filter(Boolean).join(", ")}
              {e.nameBn && (
                <span lang="bn" className="lede-bn" style={{ display: "block" }}>
                  {e.nameBn}
                </span>
              )}
            </p>
          )}
        </div>
        <div className="inline-row no-print">
          <div className="stepper">
            <button className="quiet" aria-label={tr("Previous month")} onClick={() => setMonth(addMonths(month, -1))}>
              ‹
            </button>
            <input aria-label={tr("Month")} type="month" value={month} onChange={(ev) => ev.target.value && setMonth(ev.target.value)} />
            <button className="quiet" aria-label={tr("Next month")} onClick={() => setMonth(addMonths(month, 1))}>
              ›
            </button>
          </div>
          <button onClick={() => window.print()} disabled={!card}>
            {tr("Print")}
          </button>
          <button onClick={exportCsv} disabled={!card}>
            {tr("Download Excel")}
          </button>
        </div>
      </div>

      <ErrorNotice message={error} />
      {card && t && (
        <>
          <h2 className="card-month">{monthLabel(month)}</h2>
          <dl className="facts tally">
            <div>
              <dt>{tr("Present")}</dt>
              <dd>
                {t.present} <span className="muted small">{tr("of {n} working days", { n: t.scheduled })}</span>
              </dd>
            </div>
            <div>
              <dt>{tr("Late")}</dt>
              <dd>
                {t.late} {t.lateMinutes > 0 && <span className="muted small">{tr("{time} in all", { time: formatMinutes(t.lateMinutes) })}</span>}
              </dd>
            </div>
            <div>
              <dt>{tr("Absent")}</dt>
              <dd>{t.absent}</dd>
            </div>
            <div>
              <dt>{tr("Leave")}</dt>
              <dd>
                {t.leave} {t.unpaidLeave > 0 && <span className="muted small">{tr("{n} unpaid", { n: t.unpaidLeave })}</span>}
              </dd>
            </div>
            <div>
              <dt>{tr("Missed punches")}</dt>
              <dd>{t.missedPunch}</dd>
            </div>
            <div>
              <dt>{tr("Worked")}</dt>
              <dd>{formatMinutes(t.workedMinutes) || "0h"}</dd>
            </div>
            {t.awayMinutes > 0 && (
              <div>
                <dt>{tr("Away")}</dt>
                <dd>{formatMinutes(t.awayMinutes)}</dd>
              </div>
            )}
            <div>
              <dt>{tr("Overtime")}</dt>
              <dd>{formatMinutes(t.overtimeMinutes) || "0h"}</dd>
            </div>
          </dl>

          <div className="table-wrap" style={{ marginTop: "1.5rem" }}>
            <table className="job-card">
              <thead>
                <tr>
                  <th>{tr("Date")}</th>
                  <th>{tr("Shift")}</th>
                  <th className="num">{tr("In")}</th>
                  <th className="num">{tr("Out")}</th>
                  <th className="num">{tr("Worked")}</th>
                  <th className="num">{tr("Away")}</th>
                  <th className="num">{tr("Late")}</th>
                  <th className="num">{tr("Left early")}</th>
                  <th className="num">{tr("Overtime")}</th>
                  <th>{tr("Status")}</th>
                  <th className="no-print">
                    <span className="visually-hidden">{tr("Actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {card.days.map((d) => (
                  <tr key={d.date} className={d.kind !== "work" ? "rest-day" : d.date === today ? "is-today" : undefined}>
                    <td className="nowrap">
                      <Link to={`/attendance?date=${d.date}`} className="row-link">
                        {shortDay(d.date)}
                      </Link>
                    </td>
                    <td className="muted small">{d.kind === "work" ? d.shiftName : ""}</td>
                    <td className="num">
                      <PunchTimes day={d} side="in" />
                    </td>
                    <td className="num">
                      <PunchTimes day={d} side="out" />
                    </td>
                    <td className="num">
                      <LiveWorked day={d} />
                    </td>
                    <td className="num">{formatMinutes(d.awayMinutes)}</td>
                    <td className="num">{formatMinutes(d.lateMinutes)}</td>
                    <td className="num">{formatMinutes(d.earlyLeaveMinutes)}</td>
                    <td className="num">{formatMinutes(d.overtimeMinutes)}</td>
                    <td>{d.status !== "not_employed" && <DayBadge day={d} />}</td>
                    <td className="actions no-print">
                      {(d.status === "absent" || d.missedPunch) && (
                        <Link className="small" to={`/attendance/corrections?employeeId=${id}&date=${d.date}`}>
                          {tr("Add a punch")}
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="print-only small" style={{ marginTop: "2.5rem" }}>
            {tr("Checked by:")} ______________________ &nbsp; {tr("Signature of employee:")} ______________________
          </p>
        </>
      )}
    </>
  );
}
