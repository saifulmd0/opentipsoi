import { useCallback, useEffect, useState, type FormEvent } from "react";
import { downloadXlsx } from "../xlsx";
import { Link, useSearchParams } from "react-router-dom";
import { api, type Employee, type LeaveAdjustment, type LeaveBalances, type LeaveCheck, type LeaveRequest, type LeaveStatus, type LeaveType } from "../api";
import { useAuth } from "../auth";
import { ScopeFilters, SubNav } from "../components/attendance";
import { Avatar, ErrorNotice, useOrg } from "../components/common";
import { useDates, useT } from "../i18n";
import { dateSpan, dayKey, dayNumber, takeable, timeAgo } from "../format";

type T = ReturnType<typeof useT>;

export function LeaveNav() {
  const t = useT();
  const pending = usePendingLeave();
  return (
    <SubNav
      label={t("Leave")}
      links={[
        { to: "/leave", text: t("Requests"), end: true, count: pending },
        { to: "/leave/balances", text: t("Balances") },
        { to: "/leave/types", text: t("Leave types") },
      ]}
    />
  );
}

/** How many leave requests wait for a decision. */
export function usePendingLeave(): number {
  const [count, setCount] = useState(0);
  const load = useCallback(() => {
    api<LeaveRequest[]>("/api/leave/requests?status=pending")
      .then((l) => setCount(l.length))
      .catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    window.addEventListener("leave-changed", load);
    return () => window.removeEventListener("leave-changed", load);
  }, [load]);
  return count;
}
export const leaveChanged = () => window.dispatchEvent(new Event("leave-changed"));

export function useLeaveTypes(activeOnly = true) {
  const [types, setTypes] = useState<LeaveType[]>([]);
  const load = useCallback(() => {
    api<LeaveType[]>("/api/leave/types")
      .then((t) => setTypes(activeOnly ? t.filter((x) => x.active) : t))
      .catch(() => undefined);
  }, [activeOnly]);
  useEffect(load, [load]);
  return { types, reload: load };
}

const STATUS: Record<LeaveStatus, { label: string; tone: string }> = {
  pending: { label: "Waiting", tone: "warn" },
  approved: { label: "Approved", tone: "good" },
  rejected: { label: "Rejected", tone: "bad" },
  cancelled: { label: "Cancelled", tone: "quiet" },
};

export function LeaveStatusBadge({ request }: { request: LeaveRequest }) {
  const t = useT();
  const s = STATUS[request.status];
  const waitingFor = request.status === "pending" ? (request.needsManager && !request.managerAt ? "for line manager" : "for HR") : null;
  return (
    <span className="small">
      <span className={`tone ${s.tone}`}>{t(s.label)}</span>
      {waitingFor && <div className="muted">{t(waitingFor)}</div>}
      {request.status === "pending" && request.managerByName && <div className="muted">{t("OK'd by {name}", { name: request.managerByName })}</div>}
      {request.status !== "pending" && request.decidedByName && <div className="muted">{t("by {name}", { name: request.decidedByName })}</div>}
    </span>
  );
}

/** leaveWhen in the chosen language. */
export function useLeaveWhen() {
  const t = useT();
  const d = useDates();
  return (r: { from: string; to: string; halfDay: "first" | "second" | null }) => `${d.span(r.from, r.to)}${r.halfDay ? `, ${t(r.halfDay === "first" ? "morning" : "afternoon")}` : ""}`;
}

export function leaveWhen(r: { from: string; to: string; halfDay: "first" | "second" | null }, t: (text: string) => string = (s) => s) {
  return `${dateSpan(r.from, r.to)}${r.halfDay ? `, ${t(r.halfDay === "first" ? "morning" : "afternoon")}` : ""}`;
}

const TABS = [
  { key: "pending", label: "Waiting" },
  { key: "approved", label: "Approved" },
  { key: "all", label: "All" },
] as const;

export function LeaveRequestsPage() {
  const t = useT();
  const d = useDates();
  const [params] = useSearchParams();
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("pending");
  const [list, setList] = useState<LeaveRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [acting, setActing] = useState<{ id: number; action: "reject" | "cancel" } | null>(null);
  const [note, setNote] = useState("");

  const load = useCallback(() => {
    const year = new Date().getFullYear();
    api<LeaveRequest[]>(`/api/leave/requests?status=${tab}${tab === "pending" ? "" : `&year=${year}`}`)
      .then((l) => {
        setList(l);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [tab]);
  useEffect(load, [load]);

  async function act(id: number, action: "approve" | "reject" | "cancel", text?: string) {
    setError(null);
    setNotice(null);
    try {
      if (action === "cancel") await api(`/api/leave/requests/${id}/cancel`, { method: "POST", body: { note: text } });
      else await api(`/api/leave/requests/${id}/decision`, { method: "POST", body: { approve: action === "approve", note: text } });
      setActing(null);
      setNote("");
      load();
      leaveChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <LeaveNav />
      <div className="page-head">
        <div>
          <h1>{t("Leave")}</h1>
          <p>{t("Record leave, and approve what people ask for. Approved leave shows on attendance instead of absent.")}</p>
        </div>
      </div>

      <RecordLeave
        initialEmployeeId={params.get("employeeId") ?? ""}
        initialDate={params.get("date") ?? ""}
        onSaved={(r) => {
          setNotice(t("{name}: {days} of {type} recorded ({when}).", { name: r.employeeName, days: d.days(r.days), type: r.typeName, when: leaveWhen(r, t) }));
          load();
        }}
      />
      {notice && (
        <p className="notice good" role="status">
          {notice}
        </p>
      )}

      <section className="section">
        <div className="chips" role="group" aria-label={t("Show")}>
          {TABS.map((tb) => (
            <button key={tb.key} className="chip" aria-pressed={tab === tb.key} onClick={() => setTab(tb.key)}>
              {t(tb.label)}
            </button>
          ))}
          {list && list.length > 0 && (
            <button
              className="quiet"
              style={{ marginLeft: "auto" }}
              onClick={() =>
                downloadXlsx(`leave-${tab}.csv`, [
                  ["Employee", "Code", "Leave", "From", "To", "Half day", "Days", "Status", "Reason", "Asked by", "Decided by"],
                  ...list.map((r) => [r.employeeName, r.employeeCode, r.typeName, r.from, r.to, r.halfDay ?? "", r.days, r.status, r.reason, r.requestedByName, r.decidedByName ?? ""]),
                ])
              }
            >
              {t("Download Excel")}
            </button>
          )}
        </div>
        <ErrorNotice message={error} />
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t("Employee")}</th>
                <th>{t("Leave")}</th>
                <th>{t("When")}</th>
                <th className="num">{t("Days")}</th>
                <th>{t("Reason")}</th>
                <th>{t("Status")}</th>
                <th>
                  <span className="visually-hidden">{t("Actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list?.length === 0 && (
                <tr>
                  <td colSpan={7} className="empty">
                    {tab === "pending" ? t("No leave is waiting for approval.") : t("No leave this year yet.")}
                  </td>
                </tr>
              )}
              {list?.map((r) => (
                <tr key={r.id}>
                  <td>
                    <div className="person">
                      <Avatar name={r.employeeName} />
                      <div>
                        <Link className="row-link" to={`/employees/${r.employeeId}?tab=leave`}>
                          {r.employeeName}
                        </Link>
                        <div className="muted small">{r.employeeCode}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    {r.typeName}
                    {!r.paid && <div className="muted small">{t("Unpaid")}</div>}
                  </td>
                  <td className="nowrap">{leaveWhen(r, t)}</td>
                  <td className="num">{dayNumber(r.days)}</td>
                  <td className="small">
                    {r.reason || <span className="muted">{t("No reason given")}</span>}
                    <div className="muted">
                      {t("Asked by {name}, {when}", { name: r.requestedByName, when: timeAgo(r.requestedAt) })}
                    </div>
                    {r.decisionNote && <div className="muted">{t("Note: {note}", { note: r.decisionNote })}</div>}
                  </td>
                  <td>
                    <LeaveStatusBadge request={r} />
                  </td>
                  <td className="actions">
                    {acting?.id === r.id ? (
                      <form
                        className="inline-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void act(r.id, acting.action, note);
                        }}
                      >
                        <input aria-label={t("Note")} placeholder={t("Note (optional)")} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
                        <button className="danger" type="submit">
                          {acting.action === "reject" ? t("Reject") : t("Cancel leave")}
                        </button>
                        <button type="button" className="quiet" onClick={() => setActing(null)}>
                          {t("Back")}
                        </button>
                      </form>
                    ) : (
                      <>
                        {r.status === "pending" && (
                          <>
                            <button className="primary" onClick={() => void act(r.id, "approve")}>
                              {t("Approve")}
                            </button>{" "}
                            <button onClick={() => setActing({ id: r.id, action: "reject" })}>{t("Reject")}</button>{" "}
                          </>
                        )}
                        {r.status === "approved" && (
                          <button className="quiet danger" onClick={() => setActing({ id: r.id, action: "cancel" })}>
                            {t("Cancel")}
                          </button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/** The record-leave form with a live check of days and balance. */
function RecordLeave({ initialEmployeeId, initialDate, onSaved }: { initialEmployeeId: string; initialDate: string; onSaved: (r: LeaveRequest) => void }) {
  const t = useT();
  const { types } = useLeaveTypes();
  const [people, setPeople] = useState<Employee[]>([]);
  const [form, setForm] = useState({
    employeeId: initialEmployeeId,
    leaveTypeId: "",
    from: initialDate || dayKey(new Date()),
    to: initialDate || dayKey(new Date()),
    half: "",
    reason: "",
  });
  const [check, setCheck] = useState<LeaveCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Employee[]>("/api/employees").then(setPeople).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!form.leaveTypeId && types[0]) setForm((f) => ({ ...f, leaveTypeId: String(types[0]!.id) }));
  }, [types, form.leaveTypeId]);

  const type = types.find((lt) => lt.id === Number(form.leaveTypeId));
  const body = form.employeeId && form.leaveTypeId && form.from
    ? {
        employeeId: Number(form.employeeId),
        leaveTypeId: Number(form.leaveTypeId),
        from: form.from,
        to: form.half ? form.from : form.to < form.from ? form.from : form.to,
        halfDay: form.half ? (form.half as "first" | "second") : null,
        reason: form.reason,
      }
    : null;
  const key = body ? JSON.stringify({ ...body, reason: "" }) : "";

  useEffect(() => {
    if (!key) {
      setCheck(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      api<LeaveCheck>("/api/leave/preview", { method: "POST", body: JSON.parse(key) })
        .then((c) => live && setCheck(c))
        .catch(() => live && setCheck(null));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!body) return;
    setBusy(true);
    setError(null);
    try {
      const row = await api<LeaveRequest>("/api/leave/requests", { method: "POST", body });
      setForm((f) => ({ ...f, reason: "" }));
      setCheck(null);
      onSaved(row);
      leaveChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <form className="surface" onSubmit={save}>
      <h2 style={{ marginBottom: "1rem" }}>{t("Record leave")}</h2>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="l-emp">{t("Employee")}</label>
          <select id="l-emp" required value={form.employeeId} onChange={set("employeeId")}>
            <option value="">{t("Choose a person")}</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nameEn} ({p.code})
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="l-type">{t("Leave")}</label>
          <select id="l-type" required value={form.leaveTypeId} onChange={set("leaveTypeId")}>
            {types.map((lt) => (
              <option key={lt.id} value={lt.id}>
                {lt.name}
                {lt.paid ? "" : ` (${t("unpaid")})`}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="l-from">{t("First day")}</label>
          <input
            id="l-from"
            type="date"
            required
            value={form.from}
            onChange={(e) => setForm((f) => ({ ...f, from: e.target.value, to: f.to < e.target.value ? e.target.value : f.to }))}
          />
        </div>
        <div className="field">
          <label htmlFor="l-to">{t("Last day")}</label>
          <input id="l-to" type="date" required min={form.from} disabled={!!form.half} value={form.half ? form.from : form.to} onChange={set("to")} />
        </div>
        {type?.allowHalfDay && (
          <div className="field">
            <label htmlFor="l-half">{t("Length")}</label>
            <select id="l-half" value={form.half} onChange={set("half")}>
              <option value="">{t("Whole days")}</option>
              <option value="first">{t("Half day: morning")}</option>
              <option value="second">{t("Half day: afternoon")}</option>
            </select>
          </div>
        )}
      </div>
      <div className="field" style={{ marginTop: "1rem" }}>
        <label htmlFor="l-reason">{t("Reason")}</label>
        <input id="l-reason" maxLength={1000} value={form.reason} onChange={set("reason")} placeholder={t("Optional")} />
      </div>
      {check && <LeaveCheckSummary check={check} type={type} />}
      <div className="form-actions">
        <button className="primary" type="submit" disabled={busy || !body || !!check?.problems.length}>
          {busy ? t("Saving…") : t("Record leave")}
        </button>
        <span className="muted small">{t("Leave you record is approved straight away.")}</span>
      </div>
      <div style={{ marginTop: error ? "1rem" : 0 }}>
        <ErrorNotice message={error} />
      </div>
    </form>
  );
}

export function LeaveCheckSummary({ check, type }: { check: LeaveCheck; type?: LeaveType }) {
  const t = useT();
  const d = useDates();
  const b = check.balance;
  return (
    <div className={`leave-check ${check.problems.length ? "bad" : "good"}`} role="status">
      {check.problems.length ? (
        check.problems.map((p) => <p key={p}>{p}</p>)
      ) : (
        <p>
          {t("{days} of {type}", { days: d.days(check.days), type: type?.name ?? t("leave") })}
          {b && b.available !== null && (
            <>. {t("{left} left before this, {after} after", { left: dayNumber(takeable(b.available - b.pending)), after: dayNumber(takeable(b.available - b.pending - check.days)) })}</>
          )}
          .
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Balances                                                             */
/* ------------------------------------------------------------------ */

export function LeaveBalancesPage() {
  const t = useT();
  const { org } = useOrg();
  const [year, setYear] = useState(new Date().getFullYear());
  const [scope, setScope] = useState({ branchId: "", departmentId: "" });
  const [data, setData] = useState<LeaveBalances | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    const q = new URLSearchParams({ year: String(year) });
    if (scope.branchId) q.set("branchId", scope.branchId);
    if (scope.departmentId) q.set("departmentId", scope.departmentId);
    api<LeaveBalances>(`/api/leave/balances?${q}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [year, scope]);
  useEffect(load, [load]);

  const balanceOf = (row: LeaveBalances["rows"][number], typeId: number) => row.balances.find((b) => b.leaveTypeId === typeId);

  return (
    <>
      <LeaveNav />
      <div className="page-head">
        <div>
          <h1>{t("Leave balances")}</h1>
          <p>{t("Days left this year for each kind of leave. Click a person to see their leave and add an opening balance.")}</p>
        </div>
      </div>
      <div className="filters no-print">
        <div className="stepper">
          <button className="quiet" onClick={() => setYear((y) => y - 1)} aria-label={t("Previous year")}>
            ‹
          </button>
          <strong>{year}</strong>
          <button className="quiet" onClick={() => setYear((y) => y + 1)} aria-label={t("Next year")}>
            ›
          </button>
        </div>
        <ScopeFilters org={org} branchId={scope.branchId} departmentId={scope.departmentId} onChange={(n) => setScope((s) => ({ ...s, ...n }))} />
        {data && data.rows.length > 0 && (
          <button
            className="quiet"
            onClick={() =>
              downloadXlsx(`leave-balances-${year}.csv`, [
                ["Employee", "Code", ...data.types.flatMap((t) => [`${t.code} entitled`, `${t.code} used`, `${t.code} left`])],
                ...data.rows.map((r) => [
                  r.employee.nameEn,
                  r.employee.code,
                  ...data.types.flatMap((t) => {
                    const b = balanceOf(r, t.id);
                    return b ? [b.entitlement, b.used, b.available ?? ""] : ["", "", ""];
                  }),
                ]),
              ])
            }
          >
            {t("Download Excel")}
          </button>
        )}
      </div>
      <ErrorNotice message={error} />
      {data && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t("Employee")}</th>
                {data.types.map((t) => (
                  <th key={t.id} className="num" title={t.name}>
                    {t.code}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.length === 0 && (
                <tr>
                  <td colSpan={data.types.length + 1} className="empty">
                    {t("No employees in {year}.", { year })}
                  </td>
                </tr>
              )}
              {data.rows.map((r) => (
                <tr key={r.employee.id}>
                  <td>
                    <Link className="row-link" to={`/employees/${r.employee.id}?tab=leave`}>
                      {r.employee.nameEn}
                    </Link>
                    <div className="muted small">{r.employee.code}</div>
                  </td>
                  {data.types.map((lt) => {
                    const b = balanceOf(r, lt.id);
                    if (!b) return <td key={lt.id} className="num muted">–</td>;
                    const title = [
                      t("For the year {n}", { n: dayNumber(b.entitlement) }),
                      t("used {n}", { n: dayNumber(b.used) }),
                      b.pending ? t("waiting {n}", { n: dayNumber(b.pending) }) : "",
                      b.available !== null ? t("left {n}", { n: dayNumber(b.available) }) : "",
                    ]
                      .filter(Boolean)
                      .join(", ");
                    return (
                      <td key={lt.id} className="num" title={title}>
                        {b.available === null ? <span className="muted">{b.used ? t("{n} used", { n: dayNumber(b.used) }) : t("As needed")}</span> : <strong>{dayNumber(takeable(b.available))}</strong>}
                        {b.available !== null && <span className="muted small"> / {dayNumber(takeable(b.entitlement))}</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <p className="muted small">{t("Days left / days for the year. Leave that builds up as people work counts up to {date}.", { date: data.asOf })}</p>}
    </>
  );
}

/** Leave on one employee's page: balances, history, opening balances. */
export function EmployeeLeave({ employeeId }: { employeeId: number }) {
  const t = useT();
  const { can } = useAuth();
  const [year, setYear] = useState(new Date().getFullYear());
  const [data, setData] = useState<LeaveBalances | null>(null);
  const [history, setHistory] = useState<LeaveRequest[]>([]);
  const [adjustments, setAdjustments] = useState<LeaveAdjustment[]>([]);
  const [adding, setAdding] = useState(false);
  const [adj, setAdj] = useState({ leaveTypeId: "", days: "", note: "" });
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<LeaveBalances>(`/api/leave/balances?year=${year}&employeeId=${employeeId}`).then(setData).catch((e: Error) => setError(e.message));
    api<LeaveRequest[]>(`/api/leave/requests?employeeId=${employeeId}&year=${year}`).then(setHistory).catch(() => undefined);
    api<LeaveAdjustment[]>(`/api/leave/adjustments?employeeId=${employeeId}&year=${year}`).then(setAdjustments).catch(() => undefined);
  }, [employeeId, year]);
  useEffect(load, [load]);

  async function addAdjustment(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api("/api/leave/adjustments", {
        method: "POST",
        body: { employeeId, leaveTypeId: Number(adj.leaveTypeId), year, days: Number(adj.days), note: adj.note },
      });
      setAdj({ leaveTypeId: "", days: "", note: "" });
      setAdding(false);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const row = data?.rows[0];
  return (
    <section className="section" id="leave">
      <div className="section-head">
        <h2>{t("Leave")}</h2>
        <div className="stepper">
          <button className="quiet" onClick={() => setYear((y) => y - 1)} aria-label={t("Previous year")}>
            ‹
          </button>
          <strong>{year}</strong>
          <button className="quiet" onClick={() => setYear((y) => y + 1)} aria-label={t("Next year")}>
            ›
          </button>
        </div>
      </div>
      <ErrorNotice message={error} />
      {data && !row && <p className="muted">{t("Not employed in {year}.", { year })}</p>}
      {data && row && (
        <div className="surface">
          <div className="table-wrap flat">
            <table>
              <thead>
                <tr>
                  <th>{t("Leave")}</th>
                  <th className="num">{t("For the year")}</th>
                  <th className="num">{t("Used")}</th>
                  <th className="num">{t("Waiting")}</th>
                  <th className="num">{t("Left")}</th>
                </tr>
              </thead>
              <tbody>
                {row.balances.map((b) => {
                  const lt = data.types.find((x) => x.id === b.leaveTypeId)!;
                  const parts = [
                    b.accrued ? t("{n} built up", { n: dayNumber(b.accrued) }) : "",
                    b.carriedIn ? t("{n} carried over", { n: dayNumber(b.carriedIn) }) : "",
                    b.adjustments ? t("{n} added by hand", { n: dayNumber(b.adjustments) }) : "",
                  ].filter(Boolean);
                  return (
                    <tr key={b.leaveTypeId}>
                      <td>
                        {lt.name}
                        {b.eligibleFrom && b.eligibleFrom > data.asOf && <div className="muted small">{t("Can be taken from {date}", { date: b.eligibleFrom })}</div>}
                      </td>
                      <td className="num" title={[...parts, t("exactly {n}", { n: dayNumber(b.entitlement) })].join(", ")}>
                        {b.available === null && !b.entitlement ? <span className="muted">{t("As needed")}</span> : dayNumber(takeable(b.entitlement))}
                      </td>
                      <td className="num">{dayNumber(b.used)}</td>
                      <td className="num">{b.pending ? dayNumber(b.pending) : ""}</td>
                      <td className="num">
                        <strong title={b.available !== null ? t("exactly {n}", { n: dayNumber(b.available) }) : undefined}>{b.available === null ? "–" : dayNumber(takeable(b.available))}</strong>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="form-actions">
            <Link className="button" to={`/leave?employeeId=${employeeId}`}>
              {t("Record leave")}
            </Link>
            <button className="quiet" onClick={() => setAdding((a) => !a)}>
              {t("Add an opening balance or correction")}
            </button>
          </div>
          {adding && data.types.some((lt) => lt.accrual === "per_worked_days") && (
            <p className="notice waiting small" style={{ marginTop: "1rem" }}>
              {t(
                "{names} builds up from the days people were present, counted from their punches in OpenTipsoi (including punches read back from a device). Read the devices' stored punches first, then add only leave earned before those punches, or it is counted twice.",
                {
                  names: data.types
                    .filter((lt) => lt.accrual === "per_worked_days")
                    .map((lt) => lt.name)
                    .join(", "),
                },
              )}
            </p>
          )}
          {adding && (
            <form className="form-grid" style={{ marginTop: "1rem" }} onSubmit={addAdjustment}>
              <div className="field">
                <label htmlFor="a-type">{t("Leave")}</label>
                <select id="a-type" required value={adj.leaveTypeId} onChange={(e) => setAdj((a) => ({ ...a, leaveTypeId: e.target.value }))}>
                  <option value="">{t("Choose")}</option>
                  {data.types.map((lt) => (
                    <option key={lt.id} value={lt.id}>
                      {lt.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="a-days">{t("Days (minus to take away)")}</label>
                <input id="a-days" type="number" step={0.5} min={-999} max={999} required value={adj.days} onChange={(e) => setAdj((a) => ({ ...a, days: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="a-note">{t("Why")}</label>
                <input id="a-note" required minLength={3} maxLength={300} placeholder={t("e.g. Balance from the old system")} value={adj.note} onChange={(e) => setAdj((a) => ({ ...a, note: e.target.value }))} />
              </div>
              <div className="field">
                <span className="label-spacer" aria-hidden="true">
                  &nbsp;
                </span>
                <button className="primary" type="submit">
                  {t("Add to {year}", { year })}
                </button>
              </div>
            </form>
          )}
          {adjustments.length > 0 && (
            <ul className="history">
              {adjustments.map((a) => (
                <li key={a.id}>
                  <span>
                    {a.days > 0 ? "+" : ""}
                    {dayNumber(a.days)} {a.typeName}: {a.note}
                  </span>
                  <span className="muted">
                    {a.createdBy}
                    {can("owner", "admin") && (
                      <>
                        {" "}
                        <button
                          className="linkish danger"
                          onClick={() =>
                            void api(`/api/leave/adjustments/${a.id}`, { method: "DELETE" })
                              .then(load)
                              .catch((e: Error) => setError(e.message))
                          }
                        >
                          {t("Remove")}
                        </button>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {history.length > 0 && (
        <div className="table-wrap" style={{ marginTop: "1rem" }}>
          <table>
            <thead>
              <tr>
                <th>{t("Leave")}</th>
                <th>{t("When")}</th>
                <th className="num">{t("Days")}</th>
                <th>{t("Status")}</th>
              </tr>
            </thead>
            <tbody>
              {history.map((r) => (
                <tr key={r.id}>
                  <td>
                    {r.typeName}
                    {r.reason && <div className="muted small">{r.reason}</div>}
                  </td>
                  <td className="nowrap">{leaveWhen(r, t)}</td>
                  <td className="num">{dayNumber(r.days)}</td>
                  <td>
                    <LeaveStatusBadge request={r} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Leave types                                                          */
/* ------------------------------------------------------------------ */

const ACCRUAL_LABEL = {
  yearly: "All at the start of the year",
  monthly: "A twelfth each month",
  per_worked_days: "One day per days worked",
  none: "No allowance (as needed)",
} as const;

function describeType(lt: LeaveType, t: T): string {
  const parts: string[] = [];
  if (lt.accrual === "yearly") parts.push(t("{n} days a year", { n: dayNumber(lt.daysPerYear) }));
  if (lt.accrual === "monthly") parts.push(t("{n} days a year, built up monthly", { n: dayNumber(lt.daysPerYear) }));
  if (lt.accrual === "per_worked_days") parts.push(t("1 day per {n} days worked", { n: String(lt.workedDaysPerDay) }));
  if (lt.accrual === "none") parts.push(lt.maxPerRequest ? t("up to {n} days at a time", { n: dayNumber(lt.maxPerRequest) }) : t("as needed"));
  if (lt.eligibleAfterDays) parts.push(t("after {n} days of service", { n: lt.eligibleAfterDays }));
  if (lt.carryForwardMax) parts.push(t("up to {n} carried over", { n: dayNumber(lt.carryForwardMax) }));
  if (lt.maxBalance) parts.push(t("at most {n} saved", { n: dayNumber(lt.maxBalance) }));
  if (lt.countsOffDays) parts.push(t("days off count"));
  if (lt.gender) parts.push(lt.gender === "female" ? t("women only") : lt.gender === "male" ? t("men only") : "");
  return parts.filter(Boolean).join(", ");
}

const NEW_TYPE: Omit<LeaveType, "id"> = {
  name: "",
  code: "",
  paid: true,
  accrual: "yearly",
  daysPerYear: 0,
  workedDaysPerDay: null,
  eligibleAfterDays: 0,
  carryForwardMax: 0,
  maxBalance: null,
  maxPerRequest: null,
  countsOffDays: false,
  allowHalfDay: true,
  encashable: false,
  gender: null,
  allowNegative: false,
  active: true,
  sortOrder: 10,
};

export function LeaveTypesPage() {
  const t = useT();
  const { can } = useAuth();
  const manager = can("owner", "admin");
  const { types, reload } = useLeaveTypes(false);
  const [editing, setEditing] = useState<LeaveType | "new" | null>(null);

  return (
    <>
      <LeaveNav />
      <div className="page-head">
        <div>
          <h1>{t("Leave types")}</h1>
          <p>{t("The kinds of leave people can take and how many days they get. The starting values follow the Bangladesh Labour Act 2006; check them for your company.")}</p>
        </div>
        {manager && (
          <button className="primary" onClick={() => setEditing("new")}>
            {t("New leave type")}
          </button>
        )}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("Leave")}</th>
              <th>{t("Allowance")}</th>
              <th>{t("Pay")}</th>
              <th className="num">{t("Taken")}</th>
            </tr>
          </thead>
          <tbody>
            {types.map((lt) => (
              <tr key={lt.id} className={`clickable${editing !== "new" && editing?.id === lt.id ? " selected" : ""}`} onClick={() => setEditing(lt)}>
                <td>
                  <button className="linkish" onClick={() => setEditing(lt)}>
                    <strong>{lt.name}</strong>
                  </button>{" "}
                  <span className="tag">{lt.code}</span>
                  {!lt.active && <span className="tag">{t("Off")}</span>}
                </td>
                <td className="small">{describeType(lt, t)}</td>
                <td>{lt.paid ? t("Paid") : t("Unpaid")}</td>
                <td className="num">{lt.requests ?? 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && (
        <LeaveTypeEditor
          key={editing === "new" ? "new" : editing.id}
          type={editing === "new" ? null : editing}
          canEdit={manager}
          onClose={() => setEditing(null)}
          onSaved={() => {
            reload();
            setEditing(null);
          }}
        />
      )}
    </>
  );
}

function LeaveTypeEditor({ type, canEdit, onClose, onSaved }: { type: LeaveType | null; canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [form, setForm] = useState<Omit<LeaveType, "id">>(type ?? NEW_TYPE);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const num = (k: keyof LeaveType, nullable = false) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value === "" ? (nullable ? null : 0) : Number(e.target.value) }));
  const flag = (k: keyof LeaveType) => (e: { target: { checked: boolean } }) => setForm((f) => ({ ...f, [k]: e.target.checked }));

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const { requests: _r, ...body } = form as LeaveType;
    delete (body as Partial<LeaveType>).id;
    delete (body as { createdAt?: string }).createdAt;
    try {
      if (type) await api(`/api/leave/types/${type.id}`, { method: "PATCH", body });
      else await api("/api/leave/types", { method: "POST", body });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove() {
    if (!type) return;
    if (!confirmDelete) return setConfirmDelete(true);
    try {
      await api(`/api/leave/types/${type.id}`, { method: "DELETE" });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setConfirmDelete(false);
    }
  }

  return (
    <section className="section">
      <div className="section-head">
        <h2>{type ? type.name : t("New leave type")}</h2>
        <button className="quiet" onClick={onClose}>
          {t("Close")}
        </button>
      </div>
      <form className="surface" onSubmit={save}>
        <fieldset className="plain" disabled={!canEdit}>
          {!canEdit && <p className="muted small" style={{ marginBottom: "1rem" }}>{t("Only owners and admins can change leave types.")}</p>}
          <div className="form-grid">
            <div className="field">
              <label htmlFor="t-name">{t("Name")}</label>
              <input id="t-name" required maxLength={60} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="t-code">{t("Short code")}</label>
              <input id="t-code" required maxLength={8} value={form.code} onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))} />
            </div>
            <div className="field">
              <label htmlFor="t-accrual">{t("How it builds up")}</label>
              <select id="t-accrual" value={form.accrual} onChange={(e) => setForm((f) => ({ ...f, accrual: e.target.value as LeaveType["accrual"] }))}>
                {Object.entries(ACCRUAL_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {t(v)}
                  </option>
                ))}
              </select>
            </div>
            {(form.accrual === "yearly" || form.accrual === "monthly") && (
              <div className="field">
                <label htmlFor="t-days">{t("Days a year")}</label>
                <input id="t-days" type="number" min={0} max={366} step={0.5} value={form.daysPerYear} onChange={num("daysPerYear")} />
                {form.accrual === "yearly" && <span className="hint">{t("Someone who joins during the year gets their share.")}</span>}
              </div>
            )}
            {form.accrual === "per_worked_days" && (
              <div className="field">
                <label htmlFor="t-per">{t("Days worked for one day of leave")}</label>
                <input id="t-per" type="number" min={1} max={365} required value={form.workedDaysPerDay ?? ""} onChange={num("workedDaysPerDay", true)} />
              </div>
            )}
            <div className="field">
              <label htmlFor="t-elig">{t("Can be taken after (days of service)")}</label>
              <input id="t-elig" type="number" min={0} max={3650} value={form.eligibleAfterDays} onChange={num("eligibleAfterDays")} />
            </div>
            <div className="field">
              <label htmlFor="t-carry">{t("Carry over to next year (days)")}</label>
              <input id="t-carry" type="number" min={0} max={366} step={0.5} value={form.carryForwardMax} onChange={num("carryForwardMax")} />
              <span className="hint">{t("0: unused days are lost at the end of the year.")}</span>
            </div>
            <div className="field">
              <label htmlFor="t-max">{t("Most days saved up")}</label>
              <input id="t-max" type="number" min={0} max={999} step={0.5} placeholder={t("No limit")} value={form.maxBalance ?? ""} onChange={num("maxBalance", true)} />
            </div>
            <div className="field">
              <label htmlFor="t-per-req">{t("Most days at a time")}</label>
              <input id="t-per-req" type="number" min={0} max={999} step={0.5} placeholder={t("No limit")} value={form.maxPerRequest ?? ""} onChange={num("maxPerRequest", true)} />
            </div>
            <div className="field">
              <label htmlFor="t-gender">{t("Who can take it")}</label>
              <select id="t-gender" value={form.gender ?? ""} onChange={(e) => setForm((f) => ({ ...f, gender: (e.target.value || null) as LeaveType["gender"] }))}>
                <option value="">{t("Everyone")}</option>
                <option value="female">{t("Women")}</option>
                <option value="male">{t("Men")}</option>
              </select>
            </div>
          </div>
          <div className="checks" style={{ marginTop: "1rem" }}>
            <label className="check">
              <input type="checkbox" checked={form.paid} onChange={flag("paid")} />
              <span>{t("Paid leave (unpaid leave is taken off salary)")}</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={form.allowHalfDay} onChange={flag("allowHalfDay")} />
              <span>{t("Can be taken as half days")}</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={form.countsOffDays} onChange={flag("countsOffDays")} />
              <span>{t("Weekly days off and holidays inside the leave count as leave (e.g. maternity leave)")}</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={form.allowNegative} onChange={flag("allowNegative")} />
              <span>{t("Can be taken before it is earned (balance can go below zero)")}</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={form.encashable} onChange={flag("encashable")} />
              <span>{t("Unused days are paid out when someone leaves")}</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={form.active} onChange={flag("active")} />
              <span>{t("In use (switch off to stop new leave of this kind)")}</span>
            </label>
          </div>
          {canEdit && (
            <div className="form-actions">
              <button className="primary" type="submit">
                {type ? t("Save") : t("Create leave type")}
              </button>
              {type && (
                <button type="button" className="danger" onClick={() => void remove()}>
                  {confirmDelete ? t("Click again to delete") : t("Delete")}
                </button>
              )}
            </div>
          )}
        </fieldset>
        <div style={{ marginTop: error ? "1rem" : 0 }}>
          <ErrorNotice message={error} />
        </div>
      </form>
    </section>
  );
}
