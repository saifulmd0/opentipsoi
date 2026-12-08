import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, type Holiday, type Roster, type Shift, type ShiftRuleChange } from "../api";
import { useAuth } from "../auth";
import { ScopeFilters, SchedulesNav } from "../components/attendance";
import { ErrorNotice, useOrg } from "../components/common";
import { addDaysKey, dayKey, formatClock, shiftHours, shortDay, WEEK_ORDER, WEEKDAYS, weekdayOf } from "../format";
import { useT } from "../i18n";
import { TimeInput } from "../components/TimeInput";

type T = ReturnType<typeof useT>;

/** offDaysLabel from format.ts, in the chosen language. */
function offDaysText(days: number[], t: T): string {
  if (days.length === 0) return t("None");
  return WEEK_ORDER.filter((d) => days.includes(d))
    .map((d) => t(WEEKDAYS[d]!.slice(0, 3)))
    .join(", ");
}

/** shiftHours from format.ts, in the chosen language. */
const hoursText = (s: { startTime: string; endTime: string }, t: T): string => shiftHours(s, t("next day"));

function useShifts() {
  const [shifts, setShifts] = useState<Shift[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api<Shift[]>("/api/shifts")
      .then((s) => {
        setShifts(s);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  return { shifts, error, reload: load };
}

/* ------------------------------------------------------------------ */
/* Shifts                                                               */
/* ------------------------------------------------------------------ */

interface ShiftForm {
  name: string;
  startTime: string;
  endTime: string;
  graceMinutes: string;
  earlyLeaveGraceMinutes: string;
  halfDayHours: string;
  checkInOpensMinutes: string;
  overtime: boolean;
  overtimeMinimumMinutes: string;
  overtimeRoundingMinutes: string;
  weeklyOffDays: number[];
  isDefault: boolean;
}

const NEW_SHIFT: ShiftForm = {
  name: "",
  startTime: "09:00",
  endTime: "18:00",
  graceMinutes: "15",
  earlyLeaveGraceMinutes: "0",
  halfDayHours: "",
  checkInOpensMinutes: "240",
  overtime: false,
  overtimeMinimumMinutes: "30",
  overtimeRoundingMinutes: "0",
  weeklyOffDays: [5],
  isDefault: false,
};

const toShiftForm = (s: Shift): ShiftForm => ({
  name: s.name,
  startTime: s.startTime,
  endTime: s.endTime,
  graceMinutes: String(s.graceMinutes),
  earlyLeaveGraceMinutes: String(s.earlyLeaveGraceMinutes),
  halfDayHours: s.halfDayMinutes === null ? "" : String(s.halfDayMinutes / 60),
  checkInOpensMinutes: String(s.checkInOpensMinutes),
  overtime: s.overtime,
  overtimeMinimumMinutes: String(s.overtimeMinimumMinutes),
  overtimeRoundingMinutes: String(s.overtimeRoundingMinutes),
  weeklyOffDays: s.weeklyOffDays,
  isDefault: s.isDefault,
});

/** Whether two versions of a shift would count attendance differently. */
function sameRules(a: ReturnType<typeof toShiftBody>, b: ReturnType<typeof toShiftBody>): boolean {
  const rules = ({ name: _n, isDefault: _d, ...r }: ReturnType<typeof toShiftBody>) => JSON.stringify({ ...r, weeklyOffDays: [...r.weeklyOffDays].sort() });
  return rules(a) === rules(b);
}

const toShiftBody = (f: ShiftForm) => ({
  name: f.name,
  startTime: f.startTime,
  endTime: f.endTime,
  graceMinutes: Number(f.graceMinutes || 0),
  earlyLeaveGraceMinutes: Number(f.earlyLeaveGraceMinutes || 0),
  halfDayMinutes: f.halfDayHours.trim() === "" ? null : Math.round(Number(f.halfDayHours) * 60),
  checkInOpensMinutes: Number(f.checkInOpensMinutes || 240),
  overtime: f.overtime,
  overtimeMinimumMinutes: Number(f.overtimeMinimumMinutes || 0),
  overtimeRoundingMinutes: Number(f.overtimeRoundingMinutes || 0),
  weeklyOffDays: f.weeklyOffDays,
  isDefault: f.isDefault,
});

export function ShiftsPage() {
  const t = useT();
  const { can } = useAuth();
  const manager = can("owner", "admin");
  const { shifts, error, reload } = useShifts();
  const [editing, setEditing] = useState<Shift | "new" | null>(null);

  const selected = editing === "new" ? null : editing ? (shifts?.find((s) => s.id === editing.id) ?? null) : null;

  return (
    <>
      <SchedulesNav />
      <div className="page-head">
        <div>
          <h1>{t("Shifts")}</h1>
          <p>
            {t("Working hours, days off and the rules for late, early leave, half days and overtime. Everyone without a shift of their own works the default shift.")}
          </p>
        </div>
        {manager && (
          <button className="primary" onClick={() => setEditing("new")}>
            {t("New shift")}
          </button>
        )}
      </div>
      <ErrorNotice message={error} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("Shift")}</th>
              <th>{t("Hours")}</th>
              <th>{t("Days off")}</th>
              <th className="num">{t("Late after")}</th>
              <th>{t("Overtime")}</th>
              <th className="num">{t("People")}</th>
            </tr>
          </thead>
          <tbody>
            {shifts?.map((s) => (
              <tr key={s.id} className={`clickable${selected?.id === s.id ? " selected" : ""}`} onClick={() => setEditing(s)}>
                <td>
                  <button className="linkish" onClick={() => setEditing(s)}>
                    {s.name}
                  </button>
                  {s.isDefault && <span className="tag">{t("Default")}</span>}
                </td>
                <td className="nowrap">{hoursText(s, t)}</td>
                <td>{offDaysText(s.weeklyOffDays, t)}</td>
                <td className="num">{t("{n} min", { n: s.graceMinutes })}</td>
                <td>{s.overtime ? t("After {n} min", { n: s.overtimeMinimumMinutes }) : <span className="muted">{t("Not counted")}</span>}</td>
                <td className="num">{s.people}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <ShiftEditor
          key={editing === "new" ? "new" : editing.id}
          shift={selected}
          canEdit={manager}
          onSaved={(s) => {
            reload();
            setEditing(s);
          }}
          onDeleted={() => {
            reload();
            setEditing(null);
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

function ShiftEditor({
  shift,
  canEdit,
  onSaved,
  onDeleted,
  onClose,
}: {
  shift: Shift | null;
  canEdit: boolean;
  onSaved: (s: Shift) => void;
  onDeleted: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [form, setForm] = useState<ShiftForm>(shift ? toShiftForm(shift) : NEW_SHIFT);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const today = dayKey(new Date());
  const [applyFrom, setApplyFrom] = useState(today);
  const [everyDay, setEveryDay] = useState(false);
  const [earlier, setEarlier] = useState<ShiftRuleChange[]>([]);
  const loadEarlier = useCallback(() => {
    if (shift) api<ShiftRuleChange[]>(`/api/shifts/${shift.id}/history`).then(setEarlier).catch(() => undefined);
  }, [shift]);
  useEffect(loadEarlier, [loadEarlier]);
  const rulesChanged = !!shift && !sameRules(toShiftBody(form), toShiftBody(toShiftForm(shift)));
  const set = (k: keyof ShiftForm) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const body = toShiftBody(form);
      const from = everyDay ? "all" : applyFrom;
      const row = shift
        ? await api<Shift>(`/api/shifts/${shift.id}`, {
            method: "PATCH",
            body: { ...body, isDefault: shift.isDefault || body.isDefault, ...(rulesChanged ? { applyFrom: from } : {}) },
          })
        : await api<Shift>("/api/shifts", { method: "POST", body });
      setSaved(
        !rulesChanged
          ? t("Saved.")
          : from === "all"
            ? t("Saved. Every day, past ones too, now uses these rules.")
            : t("Saved. These rules count from {date}. Earlier days keep the old ones.", { date: shortDay(from) }),
      );
      setEveryDay(false);
      setApplyFrom(today);
      loadEarlier();
      onSaved({ ...row, people: shift?.people ?? 0 });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!shift) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    try {
      await api(`/api/shifts/${shift.id}`, { method: "DELETE" });
      onDeleted();
    } catch (err) {
      setError((err as Error).message);
      setConfirmDelete(false);
    }
  }

  const toggleDay = (d: number) =>
    setForm((f) => ({ ...f, weeklyOffDays: f.weeklyOffDays.includes(d) ? f.weeklyOffDays.filter((x) => x !== d) : [...f.weeklyOffDays, d] }));
  const overnight = form.endTime && form.startTime && form.endTime <= form.startTime;
  const fromWords = t("From {date} on. Earlier days keep the old rules, so past reports and pay stay as they were.").split("{date}");

  return (
    <section className="section">
      <div className="section-head">
        <h2>{shift ? shift.name : t("New shift")}</h2>
        <button className="quiet" onClick={onClose}>
          {t("Close")}
        </button>
      </div>
      <form className="surface" onSubmit={save}>
        <fieldset disabled={!canEdit} className="plain">
          {!canEdit && <p className="muted small" style={{ marginBottom: "1rem" }}>{t("Only owners and admins can change shift rules.")}</p>}
          <div className="form-grid">
            <div className="field">
              <label htmlFor="s-name">{t("Name")}</label>
              <input id="s-name" required maxLength={60} value={form.name} onChange={set("name")} placeholder={t("e.g. Morning, Night, Security")} />
            </div>
            <div className="field">
              <label htmlFor="s-start">{t("Starts")}</label>
              <TimeInput id="s-start" required value={form.startTime} onChange={(v) => setForm((f) => ({ ...f, startTime: v }))} />
            </div>
            <div className="field">
              <label htmlFor="s-end">{t("Ends")}</label>
              <TimeInput id="s-end" required value={form.endTime} onChange={(v) => setForm((f) => ({ ...f, endTime: v }))} />
              {overnight && <span className="hint">{t("Ends the next morning (a night shift).")}</span>}
            </div>
          </div>

          <fieldset className="plain" style={{ marginTop: "1.25rem" }}>
            <legend className="legend">{t("Weekly days off")}</legend>
            <div className="day-picks">
              {WEEK_ORDER.map((d) => (
                <label key={d} className="day-pick">
                  <input type="checkbox" checked={form.weeklyOffDays.includes(d)} onChange={() => toggleDay(d)} />
                  {t(WEEKDAYS[d]!)}
                </label>
              ))}
            </div>
          </fieldset>

          <div className="form-grid" style={{ marginTop: "1.25rem" }}>
            <div className="field">
              <label htmlFor="s-grace">{t("Late after (minutes)")}</label>
              <input id="s-grace" type="number" min={0} max={240} required value={form.graceMinutes} onChange={set("graceMinutes")} />
              <span className="hint">{t("Arriving within this many minutes of the start is on time. Late minutes count from the start.")}</span>
            </div>
            <div className="field">
              <label htmlFor="s-early">{t("Early leave allowance (minutes)")}</label>
              <input id="s-early" type="number" min={0} max={240} required value={form.earlyLeaveGraceMinutes} onChange={set("earlyLeaveGraceMinutes")} />
              <span className="hint">{t("Leaving earlier than this before the end counts as leaving early.")}</span>
            </div>
            <div className="field">
              <label htmlFor="s-half">{t("Half day if worked less than (hours)")}</label>
              <input id="s-half" type="number" min={0.5} max={24} step={0.5} value={form.halfDayHours} onChange={set("halfDayHours")} placeholder={t("No half days")} />
            </div>
          </div>

          <fieldset className="plain" style={{ marginTop: "1.25rem" }}>
            <legend className="legend">{t("Overtime")}</legend>
            <label className="check">
              <input type="checkbox" checked={form.overtime} onChange={(e) => setForm((f) => ({ ...f, overtime: e.target.checked }))} />
              <span>{t("Count overtime: time after the shift ends, and all work on days off and holidays")}</span>
            </label>
            {form.overtime && (
              <div className="form-grid" style={{ marginTop: "0.75rem" }}>
                <div className="field">
                  <label htmlFor="s-ot-min">{t("Count it from (minutes)")}</label>
                  <input id="s-ot-min" type="number" min={0} max={480} value={form.overtimeMinimumMinutes} onChange={set("overtimeMinimumMinutes")} />
                  <span className="hint">{t("Shorter overtime is ignored.")}</span>
                </div>
                <div className="field">
                  <label htmlFor="s-ot-round">{t("Round down to")}</label>
                  <select id="s-ot-round" value={form.overtimeRoundingMinutes} onChange={set("overtimeRoundingMinutes")}>
                    <option value="0">{t("Exact minutes")}</option>
                    <option value="15">{t("15 minutes")}</option>
                    <option value="30">{t("30 minutes")}</option>
                    <option value="60">{t("Whole hours")}</option>
                  </select>
                </div>
              </div>
            )}
          </fieldset>

          <details className="advanced">
            <summary>{t("Advanced")}</summary>
            <div className="form-grid" style={{ marginTop: "0.75rem" }}>
              <div className="field">
                <label htmlFor="s-opens">{t("Check-in opens (minutes before the start)")}</label>
                <input id="s-opens" type="number" min={30} max={720} value={form.checkInOpensMinutes} onChange={set("checkInOpensMinutes")} />
                <span className="hint">{t("Punches earlier than this belong to the day before. 240 suits most shifts.")}</span>
              </div>
            </div>
          </details>

          {!shift?.isDefault && (
            <label className="check" style={{ marginTop: "1rem" }}>
              <input type="checkbox" checked={form.isDefault} onChange={(e) => setForm((f) => ({ ...f, isDefault: e.target.checked }))} />
              <span>{t("Make this the default shift for everyone without one")}</span>
            </label>
          )}

          {canEdit && rulesChanged && (
            <fieldset className="plain apply-from">
              <legend className="legend">{t("Which days do the new rules count for?")}</legend>
              <label className="check">
                <input type="radio" name="apply" checked={!everyDay} onChange={() => setEveryDay(false)} />
                <span>
                  {fromWords[0]}
                  <input
                    type="date"
                    aria-label={t("First day of the new rules")}
                    value={applyFrom}
                    required={!everyDay}
                    onChange={(e) => {
                      setApplyFrom(e.target.value);
                      setEveryDay(false);
                    }}
                  />
                  {fromWords[1]}
                </span>
              </label>
              <label className="check">
                <input type="radio" name="apply" checked={everyDay} onChange={() => setEveryDay(true)} />
                <span>{t("Every day, past ones too. Use this only to fix a mistake in the rules.")}</span>
              </label>
            </fieldset>
          )}

          {canEdit && (
            <div className="form-actions">
              <button className="primary" type="submit" disabled={busy}>
                {busy ? t("Saving…") : shift ? t("Save shift") : t("Create shift")}
              </button>
              {shift && !shift.isDefault && (
                <button type="button" className="danger" onClick={() => void remove()}>
                  {confirmDelete ? t("Click again to delete") : t("Delete shift")}
                </button>
              )}
              {saved && (
                <span className="muted small" role="status">
                  {saved}
                </span>
              )}
            </div>
          )}
        </fieldset>
        {earlier.length > 0 && (
          <div style={{ marginTop: "1.25rem" }}>
            <h3 className="legend">{t("Earlier rules")}</h3>
            <ul className="history">
              {earlier.map((h, i) => (
                <li key={h.id}>
                  <span>
                    {i === earlier.length - 1
                      ? t("Until {date}", { date: shortDay(addDaysKey(h.until, -1)) })
                      : t("From {from} to {to}", { from: shortDay(earlier[i + 1]!.until), to: shortDay(addDaysKey(h.until, -1)) })}
                  </span>
                  <span>
                    {hoursText(h.rules, t)}, {t("late after {n} min", { n: h.rules.graceMinutes })}, {t("off {days}", { days: offDaysText(h.rules.weeklyOffDays, t) })}
                    {h.rules.overtime ? `, ${t("overtime counted")}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div style={{ marginTop: error ? "1rem" : 0 }}>
          <ErrorNotice message={error} />
        </div>
      </form>
      {shift && <AssignShift shift={shift} onAssigned={() => onSaved(shift)} />}
    </section>
  );
}

function AssignShift({ shift, onAssigned }: { shift: Shift; onAssigned: () => void }) {
  const t = useT();
  const { org } = useOrg();
  const [who, setWho] = useState("all");
  const [from, setFrom] = useState(dayKey(new Date()));
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function assign(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    setError(null);
    const [kind, id] = who.split(":");
    const body = kind === "branch" ? { branchId: Number(id) } : kind === "department" ? { departmentId: Number(id) } : { all: true };
    try {
      const res = await api<{ assigned: number }>(`/api/shifts/${shift.id}/assign`, { method: "POST", body: { ...body, from } });
      setMsg(
        res.assigned === 1
          ? t("1 person works {shift} from {date}.", { shift: shift.name, date: shortDay(from) })
          : t("{n} people work {shift} from {date}.", { n: res.assigned, shift: shift.name, date: shortDay(from) }),
      );
      onAssigned();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form className="surface" style={{ marginTop: "1rem" }} onSubmit={assign}>
      <h3 style={{ marginBottom: "0.75rem" }}>{t("Give this shift to a group")}</h3>
      <div className="inline-row">
        <div className="field grow">
          <label htmlFor="a-who">{t("Who")}</label>
          <select id="a-who" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="all">{t("Everyone working here")}</option>
            {org?.branches.map((b) => (
              <option key={`b${b.id}`} value={`branch:${b.id}`}>
                {t("Branch: {name}", { name: b.name })}
              </option>
            ))}
            {org?.departments.map((d) => (
              <option key={`d${d.id}`} value={`department:${d.id}`}>
                {t("Department: {name}", { name: d.name })}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="a-from">{t("From")}</label>
          <input id="a-from" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <button type="submit">{t("Assign shift")}</button>
      </div>
      <p className="muted small" style={{ marginTop: "0.75rem" }}>
        {t("To change one person, use the Shift section on their employee page.")}
      </p>
      {msg && (
        <p className="notice good" role="status" style={{ marginTop: "0.75rem" }}>
          {msg}
        </p>
      )}
      <div style={{ marginTop: error ? "0.75rem" : 0 }}>
        <ErrorNotice message={error} />
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ */
/* Roster                                                               */
/* ------------------------------------------------------------------ */

/** The Saturday on or before a day: weeks in Bangladesh start on Saturday. */
function weekStart(key: string): string {
  const dow = new Date(`${key}T00:00:00Z`).getUTCDay();
  return addDaysKey(key, -((dow + 1) % 7));
}

export function RosterPage() {
  const t = useT();
  const { org } = useOrg();
  const { shifts } = useShifts();
  const [start, setStart] = useState(weekStart(dayKey(new Date())));
  const [branchId, setBranchId] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [roster, setRoster] = useState<Roster | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const today = dayKey(new Date());

  const load = useCallback(() => {
    const p = new URLSearchParams({ from: start, to: addDaysKey(start, 6) });
    if (branchId) p.set("branchId", branchId);
    if (departmentId) p.set("departmentId", departmentId);
    api<Roster>(`/api/roster?${p}`)
      .then((r) => {
        setRoster(r);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [start, branchId, departmentId]);
  useEffect(load, [load]);

  async function change(employeeId: number, date: string, value: string) {
    const shiftId = value === "regular" ? "regular" : value === "off" ? null : Number(value);
    setSaving(`${employeeId}:${date}`);
    try {
      await api("/api/roster", { method: "PUT", body: { entries: [{ employeeId, date, shiftId }] } });
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(null);
    }
  }

  return (
    <>
      <SchedulesNav />
      <div className="page-head">
        <div>
          <h1>{t("Roster")}</h1>
          <p>{t("Change someone's shift or day off for single days. Highlighted days differ from their usual schedule.")}</p>
        </div>
      </div>
      <div className="filters">
        <div className="field">
          <label htmlFor="r-week">{t("Week starting")}</label>
          <div className="stepper">
            <button className="quiet" aria-label={t("Previous week")} onClick={() => setStart(addDaysKey(start, -7))}>
              ‹
            </button>
            <input id="r-week" type="date" value={start} onChange={(e) => e.target.value && setStart(weekStart(e.target.value))} />
            <button className="quiet" aria-label={t("Next week")} onClick={() => setStart(addDaysKey(start, 7))}>
              ›
            </button>
          </div>
        </div>
        <ScopeFilters
          org={org}
          branchId={branchId}
          departmentId={departmentId}
          onChange={(n) => {
            if (n.branchId !== undefined) setBranchId(n.branchId);
            if (n.departmentId !== undefined) setDepartmentId(n.departmentId);
          }}
        />
      </div>
      <ErrorNotice message={error} />
      <div className="table-wrap">
        <table className="roster">
          <thead>
            <tr>
              <th>{t("Name")}</th>
              {roster?.dates.map((d) => (
                <th key={d} className={d === today ? "is-today" : undefined}>
                  {t(weekdayOf(d))} <span className="muted">{Number(d.slice(8))}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {roster?.employees.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {t("No employees in this view.")}
                </td>
              </tr>
            )}
            {roster?.employees.map((e) => (
              <tr key={e.id}>
                <td>
                  <Link className="row-link" to={`/employees/${e.id}`}>
                    {e.nameEn}
                  </Link>
                  <div className="muted small">{e.code}</div>
                </td>
                {e.days.map((d) => {
                  const usual =
                    d.kind === "not_employed" ? t("Not employed") : d.kind === "holiday" ? (d.holidayName ?? t("Holiday")) : d.kind === "weekly_off" ? t("Day off") : d.shiftName;
                  const value = !d.rostered ? "regular" : d.kind === "weekly_off" ? "off" : String(d.shiftId);
                  return (
                    <td key={d.date} className={`roster-cell${d.rostered ? " changed" : ""}${d.kind !== "work" ? " resting" : ""}`}>
                      <select
                        aria-label={`${e.nameEn}, ${shortDay(d.date)}`}
                        value={value}
                        disabled={d.kind === "not_employed" || saving === `${e.id}:${d.date}`}
                        onChange={(ev) => void change(e.id, d.date, ev.target.value)}
                      >
                        <option value="regular">{d.rostered ? t("Usual schedule") : usual}</option>
                        {shifts?.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} {formatClock(s.startTime)}
                          </option>
                        ))}
                        <option value="off">{t("Day off")}</option>
                      </select>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {roster && <RotationForm people={roster.employees} shifts={shifts ?? []} onDone={load} />}
    </>
  );
}

/** Fill the roster for the people shown with a repeating pattern of shifts and days off. */
function RotationForm({ people, shifts, onDone }: { people: Roster["employees"]; shifts: Shift[]; onDone: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<number[]>([]);
  const [steps, setSteps] = useState<{ shiftId: string; days: string }[]>([
    { shiftId: "", days: "6" },
    { shiftId: "off", days: "1" },
  ]);
  const [from, setFrom] = useState(dayKey(new Date()));
  const [to, setTo] = useState(addDaysKey(dayKey(new Date()), 27));
  const [stagger, setStagger] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cycle = steps.reduce((n, s) => n + (Number(s.days) || 0), 0);

  async function fill(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      const ids = chosen.length ? chosen : people.map((p) => p.id);
      const per = stagger && ids.length > 1 ? Math.floor(cycle / ids.length) : 0;
      const res = await api<{ filled: number; cycleDays: number }>("/api/roster/rotation", {
        method: "POST",
        body: {
          employeeIds: ids,
          from,
          to,
          steps: steps.map((s) => ({ shiftId: s.shiftId === "off" ? null : Number(s.shiftId), days: Number(s.days) })),
          ...(per ? { offsets: Object.fromEntries(ids.map((id, i) => [String(id), i * per])) } : {}),
        },
      });
      setMsg(
        ids.length === 1
          ? t("Filled {filled} days for 1 person, repeating every {cycle} days.", { filled: res.filled, cycle: res.cycleDays })
          : t("Filled {filled} days for {n} people, repeating every {cycle} days.", { filled: res.filled, n: ids.length, cycle: res.cycleDays }),
      );
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function clear() {
    setError(null);
    try {
      const ids = chosen.length ? chosen : people.map((p) => p.id);
      const res = await api<{ removed: number }>("/api/roster/clear", { method: "POST", body: { employeeIds: ids, from, to } });
      setMsg(t("Removed {n} roster days. Those people are back on their usual shift.", { n: res.removed }));
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (!open)
    return (
      <p style={{ marginTop: "1rem" }}>
        <button onClick={() => setOpen(true)}>{t("Fill a rotation")}</button>{" "}
        <span className="muted small">{t("For shifts that rotate, e.g. a week of mornings, then a week of nights.")}</span>
      </p>
    );
  return (
    <form className="surface" style={{ marginTop: "1rem" }} onSubmit={fill}>
      <div className="section-head">
        <h2>{t("Fill a rotation")}</h2>
        <button type="button" className="quiet" onClick={() => setOpen(false)}>
          {t("Close")}
        </button>
      </div>
      <fieldset className="plain">
        <legend className="legend">{t("Pattern, repeated from the first day")}</legend>
        {steps.map((s, i) => (
          <div className="inline-form" key={i} style={{ marginBottom: "0.5rem" }}>
            <div className="field">
              <label htmlFor={`rot-s${i}`}>{i === 0 ? t("First") : t("Then")}</label>
              <select id={`rot-s${i}`} required value={s.shiftId} onChange={(e) => setSteps((all) => all.map((x, j) => (j === i ? { ...x, shiftId: e.target.value } : x)))}>
                <option value="">{t("Choose")}</option>
                {shifts.map((sh) => (
                  <option key={sh.id} value={sh.id}>
                    {sh.name} ({hoursText(sh, t)})
                  </option>
                ))}
                <option value="off">{t("Day off")}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor={`rot-d${i}`}>{t("For days")}</label>
              <input id={`rot-d${i}`} type="number" min={1} max={60} required value={s.days} onChange={(e) => setSteps((all) => all.map((x, j) => (j === i ? { ...x, days: e.target.value } : x)))} />
            </div>
            {steps.length > 1 && (
              <button type="button" className="quiet" onClick={() => setSteps((all) => all.filter((_, j) => j !== i))}>
                {t("Remove")}
              </button>
            )}
          </div>
        ))}
        <button type="button" className="quiet" onClick={() => setSteps((all) => [...all, { shiftId: "", days: "1" }])}>
          {t("Add a step")}
        </button>
        <p className="muted small">{t("Repeats every {n} days. Days off in the pattern replace the usual weekly day off.", { n: cycle })}</p>
      </fieldset>
      <div className="form-grid" style={{ marginTop: "1rem" }}>
        <div className="field">
          <label htmlFor="rot-from">{t("From")}</label>
          <input id="rot-from" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="rot-to">{t("To")}</label>
          <input id="rot-to" type="date" required min={from} value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="rot-who">{t("For")}</label>
          <select
            id="rot-who"
            multiple
            size={Math.min(6, people.length + 1)}
            value={chosen.map(String)}
            onChange={(e) => setChosen([...e.target.selectedOptions].map((o) => Number(o.value)))}
          >
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nameEn}
              </option>
            ))}
          </select>
          <span className="hint">{t("None chosen: everyone shown above. Hold Ctrl or ⌘ to choose several.")}</span>
        </div>
      </div>
      <label className="check" style={{ marginTop: "0.75rem" }}>
        <input type="checkbox" checked={stagger} onChange={(e) => setStagger(e.target.checked)} />
        <span>{t("Stagger people through the pattern, so they are not all on the same step")}</span>
      </label>
      <div className="form-actions">
        <button className="primary" type="submit">
          {t("Fill roster")}
        </button>
        <button type="button" className="quiet danger" onClick={() => void clear()}>
          {t("Clear roster for these dates")}
        </button>
        {msg && (
          <span className="muted small" role="status">
            {msg}
          </span>
        )}
      </div>
      <ErrorNotice message={error} />
    </form>
  );
}

/* ------------------------------------------------------------------ */
/* Holidays                                                             */
/* ------------------------------------------------------------------ */

export function HolidaysPage() {
  const t = useT();
  const { org } = useOrg();
  const [year, setYear] = useState(Number(dayKey(new Date()).slice(0, 4)));
  const [list, setList] = useState<Holiday[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ from: "", to: "", name: "", branchId: "" });
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<number | null>(null);

  const load = useCallback(() => {
    api<Holiday[]>(`/api/holidays?year=${year}`)
      .then((l) => {
        setList(l);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [year]);
  useEffect(load, [load]);

  const added = (r: { added: number; skipped: number }) =>
    `${r.added === 1 ? t("1 day added.") : t("{n} days added.", { n: r.added })}${r.skipped ? ` ${t("{n} already had a holiday and were left as they were.", { n: r.skipped })}` : ""}`;

  async function add(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    setError(null);
    try {
      const res = await api<{ added: number; skipped: number }>("/api/holidays", {
        method: "POST",
        body: { from: form.from, to: form.to || undefined, name: form.name, branchId: form.branchId ? Number(form.branchId) : null },
      });
      setMsg(added(res));
      setForm({ from: "", to: "", name: "", branchId: form.branchId });
      if (form.from.slice(0, 4) !== String(year)) setYear(Number(form.from.slice(0, 4)));
      else load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function addNational() {
    setMsg(null);
    try {
      setMsg(added(await api<{ added: number; skipped: number }>("/api/holidays/national", { method: "POST", body: { year } })));
      load();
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
    try {
      await api(`/api/holidays/${id}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <SchedulesNav />
      <div className="page-head">
        <div>
          <h1>{t("Holidays {year}", { year })}</h1>
          <p>{t("No one is counted absent on a holiday. Anyone who works one gets the time as overtime, if their shift counts overtime.")}</p>
        </div>
        <div className="stepper">
          <button className="quiet" aria-label={t("Previous year")} onClick={() => setYear(year - 1)}>
            ‹
          </button>
          <span className="stepper-value">{year}</span>
          <button className="quiet" aria-label={t("Next year")} onClick={() => setYear(year + 1)}>
            ›
          </button>
        </div>
      </div>

      <form className="surface" onSubmit={add}>
        <h2 style={{ marginBottom: "1rem" }}>{t("Add a holiday")}</h2>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="h-name">{t("Name")}</label>
            <input id="h-name" required maxLength={100} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder={t("e.g. Eid ul-Fitr")} />
          </div>
          <div className="field">
            <label htmlFor="h-from">{t("First day")}</label>
            <input id="h-from" type="date" required value={form.from} onChange={(e) => setForm((f) => ({ ...f, from: e.target.value }))} />
          </div>
          <div className="field">
            <label htmlFor="h-to">{t("Last day")}</label>
            <input id="h-to" type="date" min={form.from} value={form.to} onChange={(e) => setForm((f) => ({ ...f, to: e.target.value }))} />
            <span className="hint">{t("Leave empty for a single day.")}</span>
          </div>
          {org && org.branches.length > 0 && (
            <div className="field">
              <label htmlFor="h-branch">{t("Applies to")}</label>
              <select id="h-branch" value={form.branchId} onChange={(e) => setForm((f) => ({ ...f, branchId: e.target.value }))}>
                <option value="">{t("Every branch")}</option>
                {org.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {t("{name} only", { name: b.name })}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="form-actions">
          <button className="primary" type="submit">
            {t("Add holiday")}
          </button>
          <button type="button" onClick={() => void addNational()}>
            {t("Add {year}'s fixed-date public holidays", { year })}
          </button>
        </div>
        <p className="muted small" style={{ marginTop: "0.75rem" }}>
          {t("The fixed-date ones are 21 February, 26 March, 14 April, 1 May, 16 December and 25 December. Eid, Puja, Ashura, Buddha Purnima and other holidays that follow the moon move every year: add them from the government's holiday list.")}
        </p>
        {msg && (
          <p className="notice good" role="status" style={{ marginTop: "0.75rem" }}>
            {msg}
          </p>
        )}
      </form>

      <section className="section">
        <ErrorNotice message={error} />
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t("Date")}</th>
                <th>{t("Holiday")}</th>
                <th>{t("Applies to")}</th>
                <th>
                  <span className="visually-hidden">{t("Actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list?.length === 0 && (
                <tr>
                  <td colSpan={4} className="empty">
                    {t("No holidays in {year} yet.", { year })}
                  </td>
                </tr>
              )}
              {list?.map((h) => (
                <tr key={h.id}>
                  <td className="nowrap">{shortDay(h.date)}</td>
                  <td>{h.name}</td>
                  <td>{h.branch ?? <span className="muted">{t("Every branch")}</span>}</td>
                  <td className="actions">
                    <button className="quiet danger" onClick={() => void remove(h.id)}>
                      {confirmId === h.id ? t("Click again to remove") : t("Remove")}
                    </button>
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
