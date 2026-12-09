import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, type Correction, type Employee } from "../api";
import { useAuth } from "../auth";
import { AttendanceNav, correctionsChanged, useTimeAgo } from "../components/attendance";
import { ErrorNotice } from "../components/common";
import { dayKey, formatDate, formatTime } from "../format";
import { useT } from "../i18n";
import { TimeInput } from "../components/TimeInput";

const TABS = [
  { key: "pending", label: "Waiting" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Rejected" },
  { key: "all", label: "All" },
] as const;

const STATUS_LABEL = { pending: "Waiting for approval", approved: "Approved", rejected: "Rejected" } as const;

export function CorrectionsPage() {
  const t = useT();
  const timeAgo = useTimeAgo();
  const { me, can } = useAuth();
  const approver = can("owner", "admin");
  const [params] = useSearchParams();
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("pending");
  const [list, setList] = useState<Correction[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [people, setPeople] = useState<Employee[]>([]);
  const [form, setForm] = useState({
    employeeId: params.get("employeeId") ?? "",
    date: params.get("date") ?? dayKey(new Date()),
    time: "",
    reason: "",
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);

  const load = useCallback(() => {
    api<Correction[]>(`/api/corrections?status=${tab}`)
      .then((l) => {
        setList(l);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [tab]);
  useEffect(load, [load]);
  useEffect(() => {
    api<Employee[]>("/api/employees").then(setPeople).catch(() => undefined);
  }, []);

  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    setNotice(null);
    try {
      const row = await api<Correction>("/api/corrections", {
        method: "POST",
        body: { employeeId: Number(form.employeeId), date: form.date, time: form.time, reason: form.reason },
      });
      const who = people.find((p) => p.id === Number(form.employeeId))?.nameEn ?? t("The person");
      setNotice(
        row.status === "approved"
          ? t("Punch added. {name}'s attendance for {date} now counts it.", { name: who, date: formatDate(row.at) })
          : t("Punch sent for approval. It counts once an owner or admin approves it."),
      );
      setForm((f) => ({ ...f, time: "", reason: "" }));
      load();
      correctionsChanged();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function decide(id: number, approve: boolean) {
    setError(null);
    try {
      await api(`/api/corrections/${id}/decision`, { method: "POST", body: { approve } });
      load();
      correctionsChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove(id: number) {
    if (confirmId !== id) {
      setConfirmId(id);
      return;
    }
    setConfirmId(null);
    setError(null);
    try {
      await api(`/api/corrections/${id}`, { method: "DELETE" });
      load();
      correctionsChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <AttendanceNav />
      <div className="page-head">
        <div>
          <h1>{t("Corrections")}</h1>
          <p>
            {t("Add a punch someone forgot, or one for work away from the office.")} {approver ? t("Punches you add count at once.") : t("An owner or admin approves each one before it counts.")}
          </p>
        </div>
      </div>

      <form className="surface" onSubmit={add}>
        <h2 style={{ marginBottom: "1rem" }}>{t("Add a punch")}</h2>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="c-emp">{t("Employee")}</label>
            <select id="c-emp" required value={form.employeeId} onChange={(e) => setForm((f) => ({ ...f, employeeId: e.target.value }))}>
              <option value="">{t("Choose a person")}</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nameEn} ({p.code})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="c-date">{t("Date")}</label>
            <input id="c-date" type="date" required max={dayKey(new Date())} value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} />
          </div>
          <div className="field">
            <label htmlFor="c-time">{t("Time")}</label>
            <TimeInput id="c-time" required value={form.time} onChange={(v) => setForm((f) => ({ ...f, time: v }))} />
            <span className="hint">{t("Arrival or departure: the first punch of a day counts as in, the last as out.")}</span>
          </div>
        </div>
        <div className="field" style={{ marginTop: "1rem" }}>
          <label htmlFor="c-reason">{t("Reason")}</label>
          <input
            id="c-reason"
            required
            minLength={3}
            maxLength={500}
            value={form.reason}
            onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
            placeholder={t("e.g. Forgot to punch out, visited a client")}
          />
        </div>
        <div className="form-actions">
          <button className="primary" type="submit" disabled={busy}>
            {busy ? t("Adding…") : approver ? t("Add punch") : t("Send for approval")}
          </button>
          {form.employeeId && (
            <Link className="small" to={`/attendance/employees/${form.employeeId}?month=${form.date.slice(0, 7)}`}>
              {t("See this person's month")}
            </Link>
          )}
        </div>
        {notice && (
          <p className="notice good" role="status" style={{ marginTop: "1rem" }}>
            {notice}
          </p>
        )}
        <div style={{ marginTop: formError ? "1rem" : 0 }}>
          <ErrorNotice message={formError} />
        </div>
      </form>

      <section className="section">
        <div className="chips" role="group" aria-label={t("Show")}>
          {TABS.map((tb) => (
            <button key={tb.key} className="chip" aria-pressed={tab === tb.key} onClick={() => setTab(tb.key)}>
              {t(tb.label)}
            </button>
          ))}
        </div>
        <ErrorNotice message={error} />
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t("Employee")}</th>
                <th>{t("Punch")}</th>
                <th>{t("Reason")}</th>
                <th>{t("Added by")}</th>
                <th>{t("Status")}</th>
                <th>
                  <span className="visually-hidden">{t("Actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list?.length === 0 && (
                <tr>
                  <td colSpan={6} className="empty">
                    {tab === "pending" ? t("Nothing is waiting for approval.") : t("No corrections here yet.")}
                  </td>
                </tr>
              )}
              {list?.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link className="row-link" to={`/attendance/employees/${c.employeeId}?month=${dayKey(new Date(c.at)).slice(0, 7)}`}>
                      {c.employeeName}
                    </Link>
                    <div className="muted small">{c.employeeCode}</div>
                  </td>
                  <td className="nowrap">
                    {formatDate(c.at)} <strong>{formatTime(c.at)}</strong>
                  </td>
                  <td>
                    {c.source === "portal" ? <span className="tone info">{t("Punched from the portal")}</span> : c.reason}
                    {c.source === "portal" && (
                      <div className="muted small">
                        {c.latitude !== null && c.longitude !== null ? (
                          <a href={`https://www.openstreetmap.org/?mlat=${c.latitude}&mlon=${c.longitude}#map=17/${c.latitude}/${c.longitude}`} target="_blank" rel="noreferrer">
                            {t("Where it was")}
                          </a>
                        ) : (
                          t("No location")
                        )}
                        {c.accuracyMeters !== null && ` (±${c.accuracyMeters} m)`}
                        {c.ip && <span> · {c.ip}</span>}
                      </div>
                    )}
                  </td>
                  <td className="small">
                    {c.requestedByName}
                    <div className="muted">{timeAgo(c.requestedAt)}</div>
                  </td>
                  <td className="small">
                    <span className={`tone ${c.status === "approved" ? "good" : c.status === "rejected" ? "bad" : "warn"}`}>{t(STATUS_LABEL[c.status])}</span>
                    {c.decidedByName && c.status !== "pending" && <div className="muted">{t("by {name}", { name: c.decidedByName })}</div>}
                  </td>
                  <td className="actions">
                    {c.status === "pending" && approver && (
                      <>
                        <button className="primary" onClick={() => void decide(c.id, true)}>
                          {t("Approve")}
                        </button>{" "}
                        <button onClick={() => void decide(c.id, false)}>{t("Reject")}</button>{" "}
                      </>
                    )}
                    {(approver || (c.status === "pending" && c.requestedBy === me.id)) && (
                      <button className="quiet danger" onClick={() => void remove(c.id)}>
                        {confirmId === c.id ? t("Click again to remove") : c.status === "pending" && !approver ? t("Withdraw") : t("Remove")}
                      </button>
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
