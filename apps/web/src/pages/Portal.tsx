import { useCallback, useEffect, useState, type FormEvent } from "react";
import { BrowserRouter, Link, NavLink, Route, Routes, useParams } from "react-router-dom";
import { api, type AttendanceDay, type PortalPunchMode, type LeaveBalance, type LeaveCheck, type LeaveRequest, type LeaveType, type Payslip, type Totals } from "../api";
import { useAuth } from "../auth";
import { EmailForm, PasswordForm, TwoFactorSection } from "../components/Account";
import { DayBadge, LiveWorked, stretchesOf, useLiveWorked } from "../components/attendance";
import { ErrorNotice, KeepActiveNavInView } from "../components/common";
import { addMonths, dayKey, dayNumber, formatMinutes, formatMoney, formatTime, takeable, timeAgo } from "../format";
import { LangSwitch, useDates, useT } from "../i18n";
import { Icon } from "../components/Shell";
import { LeaveCheckSummary, LeaveStatusBadge, useLeaveWhen } from "./Leave";
import { PayslipView } from "./Payroll";
import { InstallApp } from "../install";

interface MeProfile {
  id: number;
  code: string;
  nameEn: string;
  nameBn: string | null;
  phone: string | null;
  email: string | null;
  joinedOn: string | null;
  designation: string | null;
  department: string | null;
  managerName: string | null;
  presentAddress: string | null;
  emergencyName: string | null;
  emergencyRelation: string | null;
  emergencyPhone: string | null;
  teamSize: number;
  portalPunch: PortalPunchMode;
}

interface MyMonth {
  month: string;
  today: string;
  days: AttendanceDay[];
  totals: Totals;
  /** Punches added for me that wait for approval. */
  pending: { id: number; at: string; source: "hand" | "portal" }[];
}

/** "4h 30m worked so far" while in: counts up without reloading. */
function WorkedSoFar({ day }: { day: AttendanceDay }) {
  const t = useT();
  const worked = useLiveWorked(day);
  if (!day.stillIn || worked <= 0) return null;
  return <span className="portal-worked">{t("{time} worked so far", { time: formatMinutes(worked) })}</span>;
}

/** "10:00 AM – 11:00 AM, 12:00 PM – 8:00 PM": every stretch of a day, in order. */
function stretchesText(day: AttendanceDay) {
  return stretchesOf(day)
    .map((r) => [r.in ? formatTime(r.in) : "–", r.out ? formatTime(r.out) : ""].filter(Boolean).join(" – "))
    .join(", ");
}

/** Where the phone is, if the employee lets the browser tell. Never waits more than 10 seconds. */
function currentPlace(): Promise<{ latitude: number; longitude: number; accuracy: number } | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  });
}

/**
 * Punch from the phone when the device cannot be used (a power cut, a broken
 * device). Asks once more before saving, so a stray tap does not punch.
 */
function PortalPunch({ mode, month, onDone }: { mode: PortalPunchMode; month: MyMonth | null; onDone: () => void }) {
  const t = useT();
  const [step, setStep] = useState<"idle" | "confirm" | "sending">("idle");
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (mode === "off" || !month) return null;
  const today = month.days.find((d) => d.date === month.today);
  const waitingToday = month.pending.filter((p) => dayKey(new Date(p.at)) === month.today);
  // Punches go in and out by turn, counting the ones still waiting for approval.
  const goingOut = ((today?.punches.length ?? 0) + waitingToday.length) % 2 === 1;
  const action = goingOut ? t("Punch out") : t("Punch in");

  async function punch() {
    setStep("sending");
    setError(null);
    try {
      const place = await currentPlace();
      const res = await api<{ at: string; status: string }>("/api/me/punch", { method: "POST", body: place ?? {} });
      const time = formatTime(res.at);
      setDone(
        res.status === "approved"
          ? t(goingOut ? "Punched out at {time}." : "Punched in at {time}.", { time })
          : t(goingOut ? "Punched out at {time}. It counts once HR approves it." : "Punched in at {time}. It counts once HR approves it.", { time }),
      );
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
    setStep("idle");
  }

  return (
    <section className="card portal-punch">
      <h2>{t("Punch from your phone")}</h2>
      <p className="muted small">{t("Only when the device cannot be used, for example in a power cut. Your location is saved with the punch if you allow it.")}</p>
      {waitingToday.length > 0 && (
        <p className="small">
          {t("Waiting for approval:")} {waitingToday.map((p) => formatTime(p.at)).join(", ")}
        </p>
      )}
      {step === "idle" && (
        <button className="primary" onClick={() => setStep("confirm")}>
          {action}
        </button>
      )}
      {step !== "idle" && (
        <div className="inline-row">
          <span>{t(goingOut ? "Punch out now, at {time}?" : "Punch in now, at {time}?", { time: formatTime(new Date().toISOString()) })}</span>
          <button className="primary" disabled={step === "sending"} onClick={() => void punch()}>
            {step === "sending" ? t("Saving…") : action}
          </button>
          <button className="quiet" disabled={step === "sending"} onClick={() => setStep("idle")}>
            {t("Cancel")}
          </button>
        </div>
      )}
      {done && <p className="small" role="status">{done}</p>}
      <ErrorNotice message={error} />
    </section>
  );
}

interface MyLeave {
  year: number;
  asOf: string;
  types: LeaveType[];
  balances: LeaveBalance[];
  requests: LeaveRequest[];
}

interface MyPayslip {
  id: number;
  month: string;
  net: number;
  earnings: number;
  deductions: number;
  finalizedAt: string | null;
}

interface MyTeam {
  today: string;
  rows: { employee: { id: number; code: string; nameEn: string; designation: string | null }; day: AttendanceDay | null }[];
  waiting: LeaveRequest[];
  recent?: LeaveRequest[];
}

function useMe() {
  const [me, setMe] = useState<MeProfile | null>(null);
  const load = useCallback(() => {
    api<MeProfile>("/api/me").then(setMe).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  return { me, reload: load };
}

/** The whole app for employees: their own attendance, leave, payslips and team. */
export function PortalApp() {
  const t = useT();
  const { signOut, status } = useAuth();
  const { me, reload } = useMe();
  return (
    <BrowserRouter>
      <KeepActiveNavInView />
      <header className="topbar portal-bar no-print">
        <NavLink to="/" className="wordmark" title={status.company.name}>
          <img src="/favicon.svg" alt="" width="28" height="28" />
          {status.company.name}
        </NavLink>
        <nav className="nav" aria-label="Main">
          <NavLink to="/" end>
            <Icon name="today" />
            <span>{t("Home")}</span>
          </NavLink>
          <NavLink to="/attendance">
            <Icon name="attendance" />
            <span>{t("Attendance")}</span>
          </NavLink>
          <NavLink to="/leave">
            <Icon name="leave" />
            <span>{t("Leave")}</span>
          </NavLink>
          <NavLink to="/payslips">
            <Icon name="payslip" />
            <span>{t("Payslips")}</span>
          </NavLink>
          {!!me?.teamSize && (
            <NavLink to="/team">
              <Icon name="team" />
              <span>{t("My team")}</span>
            </NavLink>
          )}
          <NavLink to="/profile">
            <Icon name="account" />
            <span>{t("Profile")}</span>
          </NavLink>
        </nav>
        <div className="topbar-end">
          <LangSwitch />
          <button className="quiet" onClick={() => void signOut()}>
            {t("Sign out")}
          </button>
        </div>
      </header>
      <main className="portal">
        <Routes>
          <Route path="/" element={<PortalHome me={me} />} />
          <Route path="/attendance" element={<PortalAttendance />} />
          <Route path="/leave" element={<PortalLeave />} />
          <Route path="/payslips" element={<PortalPayslips />} />
          <Route path="/payslips/:id" element={<PortalPayslip />} />
          <Route path="/team" element={<PortalTeam />} />
          <Route path="/profile" element={<PortalProfile me={me} onSaved={reload} />} />
          <Route path="*" element={<p>{t("That page does not exist.")}</p>} />
        </Routes>
      </main>
    </BrowserRouter>
  );
}

function PortalHome({ me }: { me: MeProfile | null }) {
  const t = useT();
  const d = useDates();
  const [month, setMonth] = useState<MyMonth | null>(null);
  const [leave, setLeave] = useState<MyLeave | null>(null);
  const [slips, setSlips] = useState<MyPayslip[]>([]);
  const [team, setTeam] = useState<MyTeam | null>(null);
  const loadMonth = useCallback(() => {
    api<MyMonth>("/api/me/attendance").then(setMonth).catch(() => undefined);
  }, []);
  useEffect(() => {
    loadMonth();
    api<MyLeave>("/api/me/leave").then(setLeave).catch(() => undefined);
    api<MyPayslip[]>("/api/me/payslips").then(setSlips).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (me?.teamSize) api<MyTeam>("/api/me/team").then(setTeam).catch(() => undefined);
  }, [me?.teamSize]);
  const today = month?.days.find((d) => d.date === month.today);
  const waiting = leave?.requests.filter((r) => r.status === "pending") ?? [];

  return (
    <>
      <section className="hero portal-hero">
        <div className="hero-text">
          <p className="hero-date">{month ? d.longDay(month.today) : ""}</p>
          <h1>{t("Hello, {name}", { name: me?.nameEn.replace(/^(md\.?|mohammad|mst\.?)\s+/i, "").split(" ")[0] ?? "" })}</h1>
          <p>
            {[me?.designation, me?.department, me?.code].filter(Boolean).join(", ")}
          </p>
        </div>
        {today && (
          <div className="portal-today">
            <DayBadge day={today} />
            <span>
              {today.punches.length > 2 ? (
                stretchesText(today)
              ) : (
                <>
                  {today.in ? t("In at {time}", { time: formatTime(today.in) }) : today.expectedIn ? t("Shift starts {time}", { time: formatTime(today.expectedIn) }) : ""}
                  {today.out && t(", out at {time}", { time: formatTime(today.out) })}
                </>
              )}
              {today.awayMinutes > 0 && <span className="muted"> ({t("{time} away", { time: formatMinutes(today.awayMinutes) })})</span>}
              <WorkedSoFar day={today} />
            </span>
          </div>
        )}
      </section>

      {team && team.waiting.length > 0 && (
        <p className="notice waiting">
          {team.waiting.length === 1 ? t("A leave request from your team is waiting for you.") : t("{n} leave requests from your team are waiting for you.", { n: team.waiting.length })}{" "}
          <Link to="/team">{t("Review")}</Link>
        </p>
      )}

      {me && <PortalPunch mode={me.portalPunch} month={month} onDone={loadMonth} />}
      <InstallApp className="portal-install" />

      <div className="cards">
        <section className="card">
          <h2>{t("This month")}</h2>
          {month && (
            <ul className="mini-tally">
              <li>
                <strong>{month.totals.present}</strong> {t("present")}
              </li>
              <li className={month.totals.late ? "warn" : undefined}>
                <strong>{month.totals.late}</strong> {t("late")}
              </li>
              <li className={month.totals.absent ? "bad" : undefined}>
                <strong>{month.totals.absent}</strong> {t("absent")}
              </li>
              <li>
                <strong>{month.totals.leave}</strong> {t("on leave")}
              </li>
            </ul>
          )}
        </section>
        <section className="card">
          <h2>{t("Leave left")}</h2>
          {leave && (
            <ul className="plain">
              {leave.balances
                .filter((b) => b.available !== null)
                .map((b) => (
                  <li key={b.leaveTypeId}>
                    <strong>{dayNumber(takeable(b.available!))}</strong> {t(leave.types.find((x) => x.id === b.leaveTypeId)?.name ?? "")}
                  </li>
                ))}
            </ul>
          )}
          {waiting.length > 0 && <p className="small warn-text">{t("{n} waiting for approval", { n: waiting.length })}</p>}
          <Link to="/leave">{t("Ask for leave")}</Link>
        </section>
        <section className="card">
          <h2>{t("Latest payslip")}</h2>
          {slips[0] ? (
            <>
              <p>
                <strong>{formatMoney(slips[0].net)}</strong> <span className="muted small">{t("for {month}", { month: d.monthLabel(slips[0].month) })}</span>
              </p>
              <Link to={`/payslips/${slips[0].id}`}>{t("Open payslip")}</Link>
            </>
          ) : (
            <p className="muted">{t("None yet.")}</p>
          )}
        </section>
      </div>
    </>
  );
}

function PortalAttendance() {
  const t = useT();
  const dates = useDates();
  const [month, setMonth] = useState(dayKey(new Date()).slice(0, 7));
  const [data, setData] = useState<MyMonth | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<MyMonth>(`/api/me/attendance?month=${month}`)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, [month]);
  const tot = data?.totals;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("My attendance")}</h1>
          <p>{t("Worked out from your punches. If a punch is missing, tell HR.")}</p>
        </div>
      </div>
      <div className="stepper">
        <button className="quiet" onClick={() => setMonth((m) => addMonths(m, -1))} aria-label={t("Previous month")}>
          ‹
        </button>
        <strong>{dates.monthLabel(month)}</strong>
        <button className="quiet" onClick={() => setMonth((m) => addMonths(m, 1))} aria-label={t("Next month")}>
          ›
        </button>
      </div>
      <ErrorNotice message={error} />
      {tot && (
        <ul className="mini-tally" style={{ margin: "1rem 0" }}>
          <li>
            <strong>{tot.present}</strong> {t("present")}
          </li>
          <li className={tot.late ? "warn" : undefined}>
            <strong>{tot.late}</strong> {t("late")}
          </li>
          <li className={tot.absent ? "bad" : undefined}>
            <strong>{tot.absent}</strong> {t("absent")}
          </li>
          <li>
            <strong>{tot.leave}</strong> {t("leave")}
          </li>
          <li>
            <strong>{formatMinutes(tot.workedMinutes) || "0h"}</strong> {t("worked")}
          </li>
          {tot.overtimeMinutes > 0 && (
            <li>
              <strong>{formatMinutes(tot.overtimeMinutes)}</strong> {t("overtime")}
            </li>
          )}
        </ul>
      )}
      <ul className="day-list">
        {data?.days
          .filter((d) => d.status !== "not_employed")
          .map((d) => (
            <li key={d.date} className={d.date === data.today ? "is-today" : d.kind !== "work" ? "rest-day" : undefined}>
              <span className="day-date">{dates.shortDay(d.date)}</span>
              <span className="day-times">
                {d.punches.length > 2 ? stretchesText(d) : `${d.in ? formatTime(d.in) : "–"} ${d.out ? `– ${formatTime(d.out)}` : ""}`}
                {d.workedMinutes > 0 && (
                  <span className="muted small">
                    {" "}
                    <LiveWorked day={d} />
                  </span>
                )}
                {d.awayMinutes > 0 && <span className="muted small"> {t("{time} away", { time: formatMinutes(d.awayMinutes) })}</span>}
              </span>
              <span className="day-status">
                <DayBadge day={d} />
                {d.late && <span className="muted small"> {t("{n} min late", { n: d.lateMinutes })}</span>}
              </span>
            </li>
          ))}
      </ul>
    </>
  );
}

function PortalLeave() {
  const t = useT();
  const dates = useDates();
  const leaveWhen = useLeaveWhen();
  const [data, setData] = useState<MyLeave | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ leaveTypeId: "", from: dayKey(new Date()), to: dayKey(new Date()), half: "", reason: "" });
  const [check, setCheck] = useState<LeaveCheck | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<MyLeave>("/api/me/leave")
      .then((d) => {
        setData(d);
        setForm((f) => (f.leaveTypeId ? f : { ...f, leaveTypeId: String(d.types[0]?.id ?? "") }));
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const type = data?.types.find((t) => t.id === Number(form.leaveTypeId));
  const body = form.leaveTypeId
    ? { leaveTypeId: Number(form.leaveTypeId), from: form.from, to: form.half ? form.from : form.to < form.from ? form.from : form.to, halfDay: form.half ? (form.half as "first" | "second") : null }
    : null;
  const key = body ? JSON.stringify(body) : "";
  useEffect(() => {
    if (!key) return;
    let live = true;
    const timer = setTimeout(() => {
      api<LeaveCheck>("/api/me/leave/preview", { method: "POST", body: JSON.parse(key) })
        .then((c) => live && setCheck(c))
        .catch(() => live && setCheck(null));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key]);

  async function ask(e: FormEvent) {
    e.preventDefault();
    if (!body) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<LeaveRequest>("/api/me/leave", { method: "POST", body: { ...body, reason: form.reason } });
      setNotice(`${t("Sent: {days} of {type}.", { days: dates.days(r.days), type: r.typeName })} ${t(r.needsManager ? "Your line manager decides first, then HR." : "HR will decide.")}`);
      setForm((f) => ({ ...f, reason: "" }));
      setCheck(null);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function withdraw(id: number) {
    try {
      await api(`/api/me/leave/${id}/cancel`, { method: "POST", body: {} });
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("My leave")}</h1>
          <p>{t("Days left for {year}, and leave you asked for.", { year: data?.year ?? new Date().getFullYear() })}</p>
        </div>
      </div>
      {data && (
        <div className="cards">
          {data.balances.map((b) => {
            const type = data.types.find((x) => x.id === b.leaveTypeId);
            if (!type) return null;
            return (
              <section className="card" key={b.leaveTypeId}>
                <h2>{t(type.name)}</h2>
                {b.available === null ? (
                  <p className="muted">
                    {t("As needed")}
                    {b.used ? `, ${t("{n} taken", { n: dayNumber(b.used) })}` : ""}
                  </p>
                ) : (
                  <p>
                    <strong className="big">{dayNumber(takeable(b.available))}</strong> <span className="muted">{t("of {n} left", { n: dayNumber(takeable(b.entitlement)) })}</span>
                  </p>
                )}
                {b.pending > 0 && <p className="small warn-text">{t("{n} waiting", { n: dayNumber(b.pending) })}</p>}
                {b.eligibleFrom && b.eligibleFrom > data.asOf && <p className="small muted">{t("From {date}", { date: dates.longDay(b.eligibleFrom) })}</p>}
              </section>
            );
          })}
        </div>
      )}

      <form className="surface" onSubmit={ask} style={{ marginTop: "1.5rem" }}>
        <h2 style={{ marginBottom: "1rem" }}>{t("Ask for leave")}</h2>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="pl-type">{t("Leave")}</label>
            <select id="pl-type" required value={form.leaveTypeId} onChange={set("leaveTypeId")}>
              {data?.types.map((lt) => (
                <option key={lt.id} value={lt.id}>
                  {t(lt.name)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="pl-from">{t("First day")}</label>
            <input id="pl-from" type="date" required value={form.from} onChange={(e) => setForm((f) => ({ ...f, from: e.target.value, to: f.to < e.target.value ? e.target.value : f.to }))} />
          </div>
          <div className="field">
            <label htmlFor="pl-to">{t("Last day")}</label>
            <input id="pl-to" type="date" required min={form.from} disabled={!!form.half} value={form.half ? form.from : form.to} onChange={set("to")} />
          </div>
          {type?.allowHalfDay && (
            <div className="field">
              <label htmlFor="pl-half">{t("Length")}</label>
              <select id="pl-half" value={form.half} onChange={set("half")}>
                <option value="">{t("Whole days")}</option>
                <option value="first">{t("Half day: morning")}</option>
                <option value="second">{t("Half day: afternoon")}</option>
              </select>
            </div>
          )}
        </div>
        <div className="field" style={{ marginTop: "1rem" }}>
          <label htmlFor="pl-reason">{t("Reason")}</label>
          <input id="pl-reason" maxLength={1000} value={form.reason} onChange={set("reason")} placeholder={t("Optional")} />
        </div>
        {check && <LeaveCheckSummary check={check} type={type} />}
        <div className="form-actions">
          <button className="primary" type="submit" disabled={busy || !body || !!check?.problems.length}>
            {busy ? t("Sending…") : t("Send request")}
          </button>
        </div>
        {notice && (
          <p className="notice good" role="status">
            {notice}
          </p>
        )}
        <ErrorNotice message={error} />
      </form>

      <section className="section">
        <h2>{t("My requests")}</h2>
        <ul className="request-list">
          {data?.requests.length === 0 && <li className="muted">{t("You have not asked for leave yet.")}</li>}
          {data?.requests.map((r) => (
            <li key={r.id}>
              <div>
                <strong>{t(r.typeName)}</strong>, {dates.days(r.days)}
                <div className="muted small">{leaveWhen(r)}</div>
                {r.decisionNote && <div className="small">{t("Note: {note}", { note: r.decisionNote })}</div>}
              </div>
              <div className="request-end">
                <LeaveStatusBadge request={r} />
                {r.status === "pending" && (
                  <button className="quiet small" onClick={() => void withdraw(r.id)}>
                    {t("Withdraw")}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function PortalPayslips() {
  const t = useT();
  const dates = useDates();
  const [slips, setSlips] = useState<MyPayslip[] | null>(null);
  useEffect(() => {
    api<MyPayslip[]>("/api/me/payslips").then(setSlips).catch(() => setSlips([]));
  }, []);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("My payslips")}</h1>
          <p>{t("Each month's payslip appears here once payroll for that month is final.")}</p>
        </div>
      </div>
      <ul className="request-list">
        {slips?.length === 0 && <li className="muted">{t("No payslips yet.")}</li>}
        {slips?.map((s) => (
          <li key={s.id}>
            <div>
              <Link to={`/payslips/${s.id}`}>
                <strong>{dates.monthLabel(s.month)}</strong>
              </Link>
              <div className="muted small">{t("Paid {when}", { when: timeAgo(s.finalizedAt) })}</div>
            </div>
            <div className="request-end">
              <strong>{formatMoney(s.net)}</strong>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function PortalPayslip() {
  const t = useT();
  const { id } = useParams();
  const { status } = useAuth();
  const [slip, setSlip] = useState<(Payslip & { month: string; currency: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Payslip & { month: string; currency: string }>(`/api/me/payslips/${id}`)
      .then(setSlip)
      .catch((e: Error) => setError(e.message));
  }, [id]);
  if (!slip) return <ErrorNotice message={error} />;
  return (
    <>
      <div className="page-head no-print">
        <p className="small">
          <Link to="/payslips">{t("My payslips")}</Link>
        </p>
        <button className="primary" onClick={() => window.print()}>
          {t("Save as PDF")}
        </button>
      </div>
      <PayslipView slip={slip} month={slip.month} currency={slip.currency} company={status.company.name} />
    </>
  );
}

function PortalTeam() {
  const t = useT();
  const dates = useDates();
  const leaveWhen = useLeaveWhen();
  const [team, setTeam] = useState<MyTeam | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api<MyTeam>("/api/me/team")
      .then(setTeam)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  async function decide(id: number, approve: boolean) {
    setError(null);
    try {
      await api(`/api/me/team/leave/${id}/decision`, { method: "POST", body: { approve } });
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("My team")}</h1>
          <p>{t("People who report to you. Leave you approve goes on to HR for the final decision.")}</p>
        </div>
      </div>
      <ErrorNotice message={error} />
      {team && team.waiting.length > 0 && (
        <section className="section">
          <h2>{t("Waiting for you")}</h2>
          <ul className="request-list">
            {team.waiting.map((r) => (
              <li key={r.id}>
                <div>
                  <strong>{r.employeeName}</strong>: {t(r.typeName)}, {dates.days(r.days)}
                  <div className="muted small">{leaveWhen(r)}</div>
                  {r.reason && <div className="small">{r.reason}</div>}
                </div>
                <div className="request-end">
                  <button className="primary" onClick={() => void decide(r.id, true)}>
                    {t("Approve")}
                  </button>
                  <button onClick={() => void decide(r.id, false)}>{t("Reject")}</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="section">
        <h2>{t("Today")}</h2>
        <ul className="request-list">
          {team?.rows.map((r) => (
            <li key={r.employee.id}>
              <div>
                <strong>{r.employee.nameEn}</strong>
                <div className="muted small">{r.employee.designation ?? r.employee.code}</div>
              </div>
              <div className="request-end">
                {r.day && <DayBadge day={r.day} />}
                {r.day?.in && <span className="muted small">{t("in {time}", { time: formatTime(r.day.in) })}</span>}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function PortalProfile({ me, onSaved }: { me: MeProfile | null; onSaved: () => void }) {
  const t = useT();
  const dates = useDates();
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (me && !form)
      setForm({
        phone: me.phone ?? "",
        presentAddress: me.presentAddress ?? "",
        emergencyName: me.emergencyName ?? "",
        emergencyRelation: me.emergencyRelation ?? "",
        emergencyPhone: me.emergencyPhone ?? "",
      });
  }, [me, form]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    try {
      await api("/api/me", { method: "PATCH", body: form });
      setSaved(true);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (!me || !form) return null;
  const set = (k: string) => (e: { target: { value: string } }) => setForm((f) => ({ ...f!, [k]: e.target.value }));
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Profile")}</h1>
          <p>
            {me.nameEn}
            {me.nameBn && <span lang="bn"> ({me.nameBn})</span>}, {me.code}
            {me.joinedOn && `. ${t("Joined {date}", { date: dates.longDay(me.joinedOn) })}`}
            {me.managerName && `. ${t("Line manager: {name}", { name: me.managerName })}`}
          </p>
        </div>
      </div>
      <form className="surface" onSubmit={save}>
        <h2 className="legend">{t("Contact details")}</h2>
        <p className="muted small">{t("Other details, such as your name, bank account and job, are changed by HR.")}</p>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="pp-phone">{t("Mobile number")}</label>
            <input id="pp-phone" type="tel" maxLength={30} value={form.phone} onChange={set("phone")} />
          </div>
          <div className="field">
            <label htmlFor="pp-addr">{t("Present address")}</label>
            <textarea id="pp-addr" rows={2} maxLength={500} value={form.presentAddress} onChange={set("presentAddress")} />
          </div>
        </div>
        <h3 className="legend" style={{ marginTop: "1rem" }}>
          {t("Emergency contact")}
        </h3>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="pp-en">{t("Name")}</label>
            <input id="pp-en" maxLength={100} value={form.emergencyName} onChange={set("emergencyName")} />
          </div>
          <div className="field">
            <label htmlFor="pp-er">{t("Relation")}</label>
            <input id="pp-er" maxLength={50} value={form.emergencyRelation} onChange={set("emergencyRelation")} />
          </div>
          <div className="field">
            <label htmlFor="pp-ep">{t("Phone")}</label>
            <input id="pp-ep" type="tel" maxLength={30} value={form.emergencyPhone} onChange={set("emergencyPhone")} />
          </div>
        </div>
        <div className="form-actions">
          <button className="primary" type="submit">
            {t("Save")}
          </button>
          {saved && (
            <span className="muted small" role="status">
              {t("Saved.")}
            </span>
          )}
        </div>
        <ErrorNotice message={error} />
      </form>
      <div style={{ marginTop: "1rem" }}>
        <EmailForm />
        <PasswordForm />
        <TwoFactorSection />
      </div>
    </>
  );
}
