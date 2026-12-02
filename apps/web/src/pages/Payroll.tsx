import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { downloadXlsx } from "../xlsx";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  api,
  type Employee,
  type EmployeeSalary,
  type Loan,
  type Payslip,
  type PayrollRun,
  type PayrollRunDetail,
  type PayrollSettings,
  type SalaryComponent,
  type SalaryLine,
  type SalaryOverview,
} from "../api";
import { useAuth } from "../auth";
import { useDates, useT } from "../i18n";
import { SubNav } from "../components/attendance";
import { Avatar, ErrorNotice } from "../components/common";
import { addMonths, dayKey, downloadCsv, formatDate, formatMinutes, formatMoney, timeAgo } from "../format";

/* ------------------------------------------------------------------ */
/* Access and navigation                                                */
/* ------------------------------------------------------------------ */

/** Owners and admins always; HR when the company allows it. */
export function usePayrollAccess(): boolean | null {
  const { me } = useAuth();
  const [hr, setHr] = useState<boolean | null>(null);
  const manager = me.role === "owner" || me.role === "admin";
  useEffect(() => {
    if (manager || me.role !== "hr") return;
    api("/api/payroll/settings")
      .then(() => setHr(true))
      .catch(() => setHr(false));
  }, [manager, me.role]);
  return manager ? true : me.role === "hr" ? hr : false;
}

function PayrollNav() {
  const t = useT();
  return (
    <SubNav
      label={t("Payroll")}
      links={[
        { to: "/payroll", text: t("Months"), end: true },
        { to: "/payroll/salaries", text: t("Salaries") },
        { to: "/payroll/loans", text: t("Advances and loans") },
        { to: "/payroll/settings", text: t("Settings") },
      ]}
    />
  );
}

function NoAccess() {
  const t = useT();
  return (
    <>
      <h1>{t("Payroll")}</h1>
      <p className="muted">{t("Only owners and admins can see payroll. An owner can let HR accounts use it in the payroll settings.")}</p>
    </>
  );
}

function useComponents() {
  const [components, setComponents] = useState<SalaryComponent[]>([]);
  const load = useCallback(() => {
    api<SalaryComponent[]>("/api/payroll/components").then(setComponents).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  return { components, reload: load };
}

const thisMonth = () => dayKey(new Date()).slice(0, 7);

/* ------------------------------------------------------------------ */
/* Months                                                               */
/* ------------------------------------------------------------------ */

export function PayrollRunsPage() {
  const t = useT();
  const dates = useDates();
  const access = usePayrollAccess();
  const navigate = useNavigate();
  const [runs, setRuns] = useState<PayrollRun[] | null>(null);
  const [month, setMonth] = useState(addMonths(thisMonth(), -1));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!access) return;
    api<PayrollRun[]>("/api/payroll/runs")
      .then(setRuns)
      .catch((e: Error) => setError(e.message));
  }, [access]);

  async function start(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const run = await api<PayrollRun>("/api/payroll/runs", { method: "POST", body: { month } });
      navigate(`/payroll/runs/${run.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  if (access === false) return <NoAccess />;
  return (
    <>
      <PayrollNav />
      <div className="page-head">
        <div>
          <h1>{t("Payroll")}</h1>
          <p>{t("Each month's pay, worked out from salaries, attendance, leave, overtime and loans. Check a draft, then make it final to lock it.")}</p>
        </div>
      </div>
      <form className="surface inline-form" onSubmit={start}>
        <div className="field">
          <label htmlFor="p-month">{t("Month")}</label>
          <input id="p-month" type="month" required value={month} onChange={(e) => setMonth(e.target.value)} />
        </div>
        <button className="primary" type="submit" disabled={busy}>
          {busy ? t("Working it out…") : t("Start payroll")}
        </button>
        <span className="muted small">{t("Takes salaries and attendance as they are now. You can recalculate a draft any time.")}</span>
      </form>
      <ErrorNotice message={error} />
      <section className="section">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t("Month")}</th>
                <th>{t("Status")}</th>
                <th className="num">{t("People paid")}</th>
                <th className="num">{t("Net pay")}</th>
                <th>{t("Last change")}</th>
              </tr>
            </thead>
            <tbody>
              {runs?.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty">
                    {t("No payroll yet. Set everyone's salary under Salaries, then start a month above.")}
                  </td>
                </tr>
              )}
              {runs?.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => navigate(`/payroll/runs/${r.id}`)}>
                  <td>
                    <Link className="row-link" to={`/payroll/runs/${r.id}`} onClick={(e) => e.stopPropagation()}>
                      {dates.monthLabel(r.month)}
                    </Link>
                  </td>
                  <td>
                    <span className={`tone ${r.status === "final" ? "good" : "warn"}`}>{r.status === "final" ? t("Final") : t("Draft")}</span>
                  </td>
                  <td className="num">{r.people}</td>
                  <td className="num">{formatMoney(r.net)}</td>
                  <td className="small muted">{r.status === "final" ? t("Made final by {name}, {when}", { name: String(r.finalizedBy), when: timeAgo(r.finalizedAt) }) : t("Worked out {when}", { when: timeAgo(r.calculatedAt) })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

const PAY_METHOD = { cash: "Cash", bank: "Bank", mobile: "Mobile wallet" } as const;

function paidTo(p: Payslip["data"]["payment"]): string {
  if (p.method === "bank") return [p.bankName, p.accountNo].filter(Boolean).join(" ") || "Bank details missing";
  if (p.method === "mobile") return [p.walletProvider, p.walletNumber].filter(Boolean).join(" ") || "Wallet details missing";
  return "Cash";
}

export function PayrollRunPage() {
  const t = useT();
  const dates = useDates();
  const access = usePayrollAccess();
  const { can } = useAuth();
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<PayrollRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [showExtra, setShowExtra] = useState(false);

  const load = useCallback(() => {
    api<PayrollRunDetail>(`/api/payroll/runs/${id}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [id]);
  useEffect(() => {
    if (access) load();
  }, [access, load]);

  async function act(action: "recalculate" | "finalize" | "reopen" | "delete") {
    if ((action === "finalize" || action === "delete" || action === "reopen") && confirm !== action) return setConfirm(action);
    setConfirm(null);
    setBusy(action);
    setError(null);
    try {
      if (action === "delete") {
        await api(`/api/payroll/runs/${id}`, { method: "DELETE" });
        navigate("/payroll");
        return;
      }
      await api(`/api/payroll/runs/${id}/${action}`, { method: "POST", body: {} });
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function hold(slip: Payslip) {
    try {
      await api(`/api/payroll/payslips/${slip.id}`, { method: "PATCH", body: { held: !slip.held } });
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const paid = useMemo(() => data?.payslips.filter((p) => !p.held && p.net > 0) ?? [], [data]);
  const totals = useMemo(
    () =>
      paid.reduce(
        (t, p) => ({ earnings: t.earnings + p.earnings, deductions: t.deductions + p.deductions, net: t.net + p.net, employerPf: t.employerPf + p.data.employerPf }),
        { earnings: 0, deductions: 0, net: 0, employerPf: 0 },
      ),
    [paid],
  );
  const warnings = data?.payslips.filter((p) => p.data.warnings.length) ?? [];

  if (access === false) return <NoAccess />;
  if (!data) return <ErrorNotice message={error} />;
  const { run } = data;
  const draft = run.status === "draft";
  const label = dates.monthLabel(run.month);

  function exportSheet() {
    const keys = new Map<string, string>();
    for (const p of data!.payslips) for (const l of p.data.lines) if (!keys.has(l.key)) keys.set(l.key, `${l.name}${l.kind === "deduction" ? " (−)" : ""}`);
    downloadXlsx(`salary-sheet-${run.month}.csv`, [
      ["Month", "Employee number", "Name", "Designation", "Department", "Days employed", "Present", "Absent", "Paid leave", "Unpaid leave", "Overtime (hours)", ...keys.values(), "Earnings", "Deductions", "Net pay", "Paid by", "Account", "On hold"],
      ...data!.payslips.map((p) => [
        run.month,
        p.data.employee.code,
        p.data.employee.nameEn,
        p.data.employee.designation ?? "",
        p.data.employee.department ?? "",
        p.data.days.employed,
        p.data.days.present,
        p.data.days.absent,
        p.data.days.paidLeave,
        p.data.days.unpaidLeave,
        (p.data.overtimeMinutes / 60).toFixed(2),
        ...[...keys.keys()].map((k) => p.data.lines.find((l) => l.key === k)?.amount ?? ""),
        p.earnings,
        p.deductions,
        p.net,
        PAY_METHOD[p.data.payment.method],
        paidTo(p.data.payment),
        p.held ? "Yes" : "",
      ]),
    ]);
  }

  function exportBank() {
    const rows = paid.filter((p) => p.data.payment.method === "bank");
    downloadCsv(`bank-transfer-${run.month}.csv`, [
      ["Employee number", "Account name", "Account number", "Bank", "Branch", "Routing number", "Amount", "Reference"],
      ...rows.map((p) => [
        p.data.employee.code,
        p.data.payment.accountName || p.data.employee.nameEn,
        p.data.payment.accountNo ?? "",
        p.data.payment.bankName ?? "",
        p.data.payment.bankBranch ?? "",
        p.data.payment.routingNo ?? "",
        p.net,
        `Salary ${run.month}`,
      ]),
    ]);
  }

  function exportWallet() {
    const rows = paid.filter((p) => p.data.payment.method === "mobile");
    downloadCsv(`mobile-wallet-${run.month}.csv`, [
      ["Employee number", "Name", "Wallet", "Wallet number", "Amount", "Reference"],
      ...rows.map((p) => [p.data.employee.code, p.data.employee.nameEn, p.data.payment.walletProvider ?? "", p.data.payment.walletNumber ?? "", p.net, `Salary ${run.month}`]),
    ]);
  }

  const byMethod = (m: "cash" | "bank" | "mobile") => paid.filter((p) => p.data.payment.method === m);

  return (
    <>
      <p className="small no-print" style={{ marginBottom: "0.75rem" }}>
        <Link to="/payroll">{t("Payroll")}</Link>
      </p>
      <div className="page-head">
        <div>
          <h1>{t("Payroll for {month}", { month: label })}</h1>
          <p>
            <span className={`tone ${draft ? "warn" : "good"}`}>{draft ? t("Draft") : t("Final")}</span>{" "}
            {draft
              ? t("Worked out {when}. Recalculate after changing salaries, attendance or leave.", { when: timeAgo(run.calculatedAt) })
              : t("Made final by {name} on {date}. Payslips are locked.", { name: String(run.finalizedBy), date: formatDate(run.finalizedAt) })}
          </p>
        </div>
        <div className="page-actions no-print">
          {draft && (
            <button onClick={() => void act("recalculate")} disabled={!!busy}>
              {busy === "recalculate" ? t("Working…") : t("Recalculate")}
            </button>
          )}
          {draft && can("owner", "admin") && (
            <button className="primary" onClick={() => void act("finalize")} disabled={!!busy}>
              {confirm === "finalize" ? t("Click again to lock") : t("Make final")}
            </button>
          )}
          {!draft && can("owner") && (
            <button onClick={() => void act("reopen")} disabled={!!busy}>
              {confirm === "reopen" ? t("Click again to reopen") : t("Reopen")}
            </button>
          )}
        </div>
      </div>
      <ErrorNotice message={error} />

      <dl className="facts tally">
        <div>
          <dt>{t("People paid")}</dt>
          <dd>{paid.length}</dd>
        </div>
        <div>
          <dt>{t("Earnings")}</dt>
          <dd>{formatMoney(totals.earnings)}</dd>
        </div>
        <div>
          <dt>{t("Deductions")}</dt>
          <dd>{formatMoney(totals.deductions)}</dd>
        </div>
        <div>
          <dt>{t("Net pay")}</dt>
          <dd>
            <strong>{formatMoney(totals.net)}</strong> <span className="muted small">{data.currency}</span>
          </dd>
        </div>
        <div>
          <dt>{t("By bank / wallet / cash")}</dt>
          <dd className="small">
            {formatMoney(byMethod("bank").reduce((s, p) => s + p.net, 0))} / {formatMoney(byMethod("mobile").reduce((s, p) => s + p.net, 0))} /{" "}
            {formatMoney(byMethod("cash").reduce((s, p) => s + p.net, 0))}
          </dd>
        </div>
        {totals.employerPf > 0 && (
          <div>
            <dt>{t("Company's provident fund")}</dt>
            <dd>{formatMoney(totals.employerPf)}</dd>
          </div>
        )}
      </dl>

      {warnings.length > 0 && (
        <div className="notice waiting" style={{ marginBottom: "1rem" }}>
          <strong>{t("Check before paying:")}</strong>
          <ul className="plain-list">
            {warnings.slice(0, 8).map((p) => (
              <li key={p.id}>
                <Link to={`/payroll/payslips/${p.id}`}>{p.data.employee.nameEn}</Link>: {p.data.warnings.join(" ")}
              </li>
            ))}
            {warnings.length > 8 && <li>{t("and {n} more.", { n: warnings.length - 8 })}</li>}
          </ul>
        </div>
      )}

      <div className="filters no-print">
        {draft && (
          <button onClick={() => setShowExtra((s) => !s)} aria-expanded={showExtra}>
            {t("Add a bonus or deduction")}
          </button>
        )}
        <button className="quiet" onClick={exportSheet}>
          {t("Salary sheet (Excel)")}
        </button>
        <button className="quiet" onClick={exportBank} disabled={!byMethod("bank").length}>
          {t("Bank transfer list")}
        </button>
        <button className="quiet" onClick={exportWallet} disabled={!byMethod("mobile").length}>
          {t("Mobile wallet list")}
        </button>
        <Link className="button quiet" to={`/payroll/runs/${run.id}/payslips`}>
          {t("Print all payslips")}
        </Link>
      </div>
      {showExtra && draft && (
        <AddExtra
          runId={run.id}
          people={data.payslips}
          onAdded={() => {
            setShowExtra(false);
            load();
          }}
        />
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("Employee")}</th>
              <th className="num">{t("Days")}</th>
              <th className="num">{t("Absent")}</th>
              <th className="num">{t("Overtime")}</th>
              <th className="num">{t("Earnings")}</th>
              <th className="num">{t("Deductions")}</th>
              <th className="num">{t("Net pay")}</th>
              <th>{t("Paid by")}</th>
              <th className="no-print">
                <span className="visually-hidden">{t("Actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.payslips.length === 0 && (
              <tr>
                <td colSpan={9} className="empty">
                  {t("No one was employed in {month}.", { month: label })}
                </td>
              </tr>
            )}
            {data.payslips.map((p) => (
              <tr key={p.id} className={p.held ? "muted-row" : undefined}>
                <td>
                  <div className="person">
                    <Avatar name={p.data.employee.nameEn} />
                    <div>
                      <Link className="row-link" to={`/payroll/payslips/${p.id}`}>
                        {p.data.employee.nameEn}
                      </Link>
                      <div className="muted small">
                        {p.data.employee.code}
                        {p.data.employee.designation && `, ${p.data.employee.designation}`}
                      </div>
                      {p.data.warnings.length > 0 && <div className="warn-text small">{p.data.warnings[0]}</div>}
                    </div>
                  </div>
                </td>
                <td className="num">
                  {p.data.days.employed < p.data.days.inMonth ? (
                    <span title={t("Days employed this month")}>
                      {p.data.days.employed}/{p.data.days.inMonth}
                    </span>
                  ) : (
                    p.data.days.present
                  )}
                </td>
                <td className={`num${p.data.days.absent + p.data.days.unpaidLeave ? " bad-text" : ""}`}>{p.data.days.absent + p.data.days.unpaidLeave || ""}</td>
                <td className="num">{p.data.overtimeMinutes ? formatMinutes(p.data.overtimeMinutes) : ""}</td>
                <td className="num">{formatMoney(p.earnings)}</td>
                <td className="num">{p.deductions ? formatMoney(p.deductions) : ""}</td>
                <td className="num">
                  <strong>{formatMoney(p.net)}</strong>
                  {p.held && <div className="muted small">{t("On hold")}</div>}
                </td>
                <td className="small">{t(PAY_METHOD[p.data.payment.method])}</td>
                <td className="actions no-print">
                  {draft && (
                    <button className="quiet" onClick={() => void hold(p)}>
                      {p.held ? t("Include") : t("Hold")}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {data.extras.length > 0 && (
        <section className="section">
          <h2>{t("Bonuses and deductions added by hand")}</h2>
          <ul className="history">
            {data.extras.map((x) => {
              const who = data.payslips.find((p) => p.employeeId === x.employeeId)?.data.employee.nameEn ?? t("Someone");
              return (
                <li key={x.id}>
                  <span>
                    {who}: {x.name} {x.kind === "deduction" ? "−" : "+"}
                    {formatMoney(x.amount)}
                    {x.note && <span className="muted"> ({x.note})</span>}
                  </span>
                  {draft && (
                    <button
                      className="linkish danger"
                      onClick={() =>
                        void api(`/api/payroll/extras/${x.id}`, { method: "DELETE" })
                          .then(load)
                          .catch((e: Error) => setError(e.message))
                      }
                    >
                      {t("Remove")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {draft && (
        <p className="small no-print" style={{ marginTop: "2rem" }}>
          <button className="linkish danger" onClick={() => void act("delete")}>
            {confirm === "delete" ? t("Click again to delete this draft") : t("Delete this draft")}
          </button>
        </p>
      )}
    </>
  );
}

function AddExtra({ runId, people, onAdded }: { runId: number; people: Payslip[]; onAdded: () => void }) {
  const t = useT();
  const [form, setForm] = useState({ who: "everyone", employeeId: "", name: "Festival bonus", kind: "earning", how: "percent", amount: "", percent: "100", percentOf: "basic", note: "" });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/api/payroll/runs/${runId}/extras`, {
        method: "POST",
        body: {
          ...(form.who === "everyone" ? { everyone: true } : { employeeIds: [Number(form.employeeId)] }),
          name: form.name,
          kind: form.kind,
          ...(form.how === "percent" ? { percent: Number(form.percent), percentOf: form.percentOf } : { amount: Number(form.amount) }),
          note: form.note || undefined,
        },
      });
      onAdded();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form className="surface" onSubmit={save} style={{ marginBottom: "1rem" }}>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="x-who">{t("For")}</label>
          <select id="x-who" value={form.who} onChange={set("who")}>
            <option value="everyone">{t("Everyone this month")}</option>
            <option value="one">{t("One person")}</option>
          </select>
        </div>
        {form.who === "one" && (
          <div className="field">
            <label htmlFor="x-emp">{t("Employee")}</label>
            <select id="x-emp" required value={form.employeeId} onChange={set("employeeId")}>
              <option value="">{t("Choose")}</option>
              {people.map((p) => (
                <option key={p.employeeId} value={p.employeeId}>
                  {p.data.employee.nameEn} ({p.data.employee.code})
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="x-name">{t("Name on the payslip")}</label>
          <input id="x-name" required maxLength={60} value={form.name} onChange={set("name")} placeholder={t("e.g. Eid bonus, Arrears, Phone bill")} />
        </div>
        <div className="field">
          <label htmlFor="x-kind">{t("Type")}</label>
          <select id="x-kind" value={form.kind} onChange={set("kind")}>
            <option value="earning">{t("Add to pay")}</option>
            <option value="deduction">{t("Take from pay")}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="x-how">{t("Amount")}</label>
          <select id="x-how" value={form.how} onChange={set("how")}>
            <option value="percent">{t("Percent of salary")}</option>
            <option value="fixed">{t("Fixed amount")}</option>
          </select>
        </div>
        {form.how === "percent" ? (
          <>
            <div className="field">
              <label htmlFor="x-pct">{t("Percent")}</label>
              <input id="x-pct" type="number" min={0} max={1000} step="any" required value={form.percent} onChange={set("percent")} />
            </div>
            <div className="field">
              <label htmlFor="x-of">{t("Of")}</label>
              <select id="x-of" value={form.percentOf} onChange={set("percentOf")}>
                <option value="basic">{t("Basic salary")}</option>
                <option value="gross">{t("Gross salary")}</option>
              </select>
            </div>
          </>
        ) : (
          <div className="field">
            <label htmlFor="x-amt">{t("Taka")}</label>
            <input id="x-amt" type="number" min={0} step="any" required value={form.amount} onChange={set("amount")} />
          </div>
        )}
        <div className="field">
          <label htmlFor="x-note">{t("Note")}</label>
          <input id="x-note" maxLength={300} value={form.note} onChange={set("note")} placeholder={t("Optional")} />
        </div>
      </div>
      <div className="form-actions">
        <button className="primary" type="submit">
          {t("Add")}
        </button>
        <span className="muted small">{t("Festival bonuses are usually a percent of basic. They stay when the month is recalculated.")}</span>
      </div>
      <ErrorNotice message={error} />
    </form>
  );
}

/* ------------------------------------------------------------------ */
/* Payslips                                                             */
/* ------------------------------------------------------------------ */

export function PayslipView({ slip, month, currency, company }: { slip: Payslip; month: string; currency: string; company: string }) {
  const t = useT();
  const dates = useDates();
  const d = slip.data;
  const earnings = d.lines.filter((l) => l.kind === "earning");
  const deductions = d.lines.filter((l) => l.kind === "deduction");
  return (
    <article className="payslip">
      <header>
        <div>
          <strong className="payslip-company">{company}</strong>
          <div className="muted">{t("Payslip for {month}", { month: dates.monthLabel(month) })}</div>
        </div>
        <div className="payslip-who">
          <strong>{d.employee.nameEn}</strong>
          {d.employee.nameBn && <div lang="bn">{d.employee.nameBn}</div>}
          <div className="muted small">
            {d.employee.code}
            {d.employee.designation && `, ${d.employee.designation}`}
            {d.employee.department && `, ${d.employee.department}`}
          </div>
        </div>
      </header>
      <dl className="payslip-days">
        <div>
          <dt>{t("Days in month")}</dt>
          <dd>{d.days.inMonth}</dd>
        </div>
        {d.days.employed < d.days.inMonth && (
          <div>
            <dt>{t("Days employed")}</dt>
            <dd>{d.days.employed}</dd>
          </div>
        )}
        <div>
          <dt>{t("Present")}</dt>
          <dd>{d.days.present}</dd>
        </div>
        <div>
          <dt>{t("Absent")}</dt>
          <dd>{d.days.absent}</dd>
        </div>
        <div>
          <dt>{t("Leave")}</dt>
          <dd>
            {d.days.paidLeave + d.days.unpaidLeave}
            {d.days.unpaidLeave > 0 && ` (${d.days.unpaidLeave} ${t("Unpaid leave").toLowerCase()})`}
          </dd>
        </div>
        <div>
          <dt>{t("Late")}</dt>
          <dd>{d.days.late}</dd>
        </div>
        <div>
          <dt>{t("Overtime")}</dt>
          <dd>{formatMinutes(d.overtimeMinutes) || "0h"}</dd>
        </div>
      </dl>
      <div className="payslip-cols">
        <table>
          <thead>
            <tr>
              <th>{t("Earnings")}</th>
              <th className="num">{currency}</th>
            </tr>
          </thead>
          <tbody>
            {earnings.map((l) => (
              <tr key={l.key}>
                <td>
                  {t(l.name)}
                  {l.detail && <div className="muted small">{l.detail}</div>}
                </td>
                <td className="num">{formatMoney(l.amount)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>{t("Total earnings")}</th>
              <th className="num">{formatMoney(slip.earnings)}</th>
            </tr>
          </tfoot>
        </table>
        <table>
          <thead>
            <tr>
              <th>{t("Deductions")}</th>
              <th className="num">{currency}</th>
            </tr>
          </thead>
          <tbody>
            {deductions.length === 0 && (
              <tr>
                <td className="muted" colSpan={2}>
                  {t("None")}
                </td>
              </tr>
            )}
            {deductions.map((l) => (
              <tr key={l.key}>
                <td>
                  {t(l.name)}
                  {l.detail && <div className="muted small">{l.detail}</div>}
                </td>
                <td className="num">{formatMoney(l.amount)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>{t("Total deductions")}</th>
              <th className="num">{formatMoney(slip.deductions)}</th>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="payslip-net">
        <span>{t("Net pay")}</span>
        <strong>
          {currency} {formatMoney(slip.net)}
        </strong>
      </div>
      <p className="small muted">
        {t("Paid by {method}", { method: t(PAY_METHOD[d.payment.method].toLowerCase()) })}
        {d.payment.method !== "cash" && `: ${paidTo(d.payment)}`}. {t("Monthly gross salary {amount}.", { amount: formatMoney(d.monthlyGross) })}
        {d.employerPf > 0 && ` ${t("The company adds {amount} to your provident fund.", { amount: formatMoney(d.employerPf) })}`}
      </p>
      <footer className="payslip-sign">
        <span>{t("Employee's signature")}</span>
        <span>{t("Authorised signature")}</span>
      </footer>
    </article>
  );
}

export function PayslipPage() {
  const t = useT();
  const dates = useDates();
  const { id } = useParams();
  const { status } = useAuth();
  const [slip, setSlip] = useState<(Payslip & { month: string; status: string; currency: string; runId: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Payslip & { month: string; status: string; currency: string; runId: number }>(`/api/payroll/payslips/${id}`)
      .then(setSlip)
      .catch((e: Error) => setError(e.message));
  }, [id]);
  if (!slip) return <ErrorNotice message={error} />;
  return (
    <>
      <div className="page-head no-print">
        <p className="small">
          <Link to={`/payroll/runs/${slip.runId}`}>{t("Payroll for {month}", { month: dates.monthLabel(slip.month) })}</Link>
          {slip.status === "draft" && (
            <>
              {" "}
              <span className="tone warn">{t("Draft: may still change")}</span>
            </>
          )}
        </p>
        <button className="primary" onClick={() => window.print()}>
          {t("Print or save as PDF")}
        </button>
      </div>
      <PayslipView slip={slip} month={slip.month} currency={slip.currency} company={status.company.name} />
    </>
  );
}

export function PayslipsPrintPage() {
  const t = useT();
  const dates = useDates();
  const { id } = useParams();
  const { status } = useAuth();
  const [data, setData] = useState<PayrollRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<PayrollRunDetail>(`/api/payroll/runs/${id}`)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, [id]);
  if (!data) return <ErrorNotice message={error} />;
  const slips = data.payslips.filter((p) => !p.held && p.net > 0);
  return (
    <>
      <div className="page-head no-print">
        <p className="small">
          <Link to={`/payroll/runs/${data.run.id}`}>{t("Payroll for {month}", { month: dates.monthLabel(data.run.month) })}</Link>: {t("{n} payslips, one per page when printed.", { n: slips.length })}
        </p>
        <button className="primary" onClick={() => window.print()}>
          {t("Print or save as PDF")}
        </button>
      </div>
      {slips.map((s) => (
        <PayslipView key={s.id} slip={s} month={data.run.month} currency={data.currency} company={status.company.name} />
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Salaries                                                             */
/* ------------------------------------------------------------------ */

export function SalariesPage() {
  const t = useT();
  const dates = useDates();
  const access = usePayrollAccess();
  const [rows, setRows] = useState<SalaryOverview[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!access) return;
    api<SalaryOverview[]>("/api/payroll/salaries")
      .then(setRows)
      .catch((e: Error) => setError(e.message));
  }, [access]);
  if (access === false) return <NoAccess />;
  const missing = rows?.filter((r) => !r.current && !r.upcoming).length ?? 0;
  return (
    <>
      <PayrollNav />
      <div className="page-head">
        <div>
          <h1>{t("Salaries")}</h1>
          <p>{t("Everyone's monthly salary today. Click a person to change it from a date on.")}</p>
        </div>
      </div>
      <ErrorNotice message={error} />
      {missing > 0 && (
        <p className="notice waiting">
          {missing === 1
            ? t("One person has no salary yet. Their payslips will be empty until one is set.")
            : t("{n} people have no salary yet. Their payslips will be empty until one is set.", { n: missing })}
        </p>
      )}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("Employee")}</th>
              <th className="num">{t("Gross a month")}</th>
              <th>{t("Since")}</th>
              <th>{t("Paid by")}</th>
            </tr>
          </thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link className="row-link" to={`/employees/${r.id}?tab=pay`}>
                    {r.nameEn}
                  </Link>
                  <div className="muted small">{r.code}</div>
                </td>
                <td className="num">
                  {r.current ? formatMoney(r.current.gross) : <span className="warn-text">{t("Not set")}</span>}
                  {r.upcoming && (
                    <div className="muted small">
                      {t("{amount} from {date}", { amount: formatMoney(r.upcoming.gross), date: dates.shortDay(r.upcoming.effectiveFrom) })}
                    </div>
                  )}
                </td>
                <td className="small">{r.current ? formatDate(`${r.current.effectiveFrom}T00:00:00`) : ""}</td>
                <td className="small">{t(PAY_METHOD[r.paymentMethod])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Salary on an employee's page: current structure, history, and a form for a new one. */
export function EmployeeSalary({ employeeId }: { employeeId: number }) {
  const t = useT();
  const dates = useDates();
  const access = usePayrollAccess();
  const { can } = useAuth();
  const { components } = useComponents();
  const [history, setHistory] = useState<EmployeeSalary[]>([]);
  const [loans, setLoans] = useState<Loan[]>([]);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<EmployeeSalary[]>(`/api/employees/${employeeId}/salary`).then(setHistory).catch(() => undefined);
    api<Loan[]>(`/api/payroll/loans?employeeId=${employeeId}`).then(setLoans).catch(() => undefined);
  }, [employeeId]);
  useEffect(() => {
    if (access) load();
  }, [access, load]);

  if (!access) return null;
  const today = dayKey(new Date());
  const current = history.find((h) => h.effectiveFrom <= today) ?? null;
  const name = (id: number) => components.find((c) => c.id === id);

  return (
    <section className="section" id="salary">
      <div className="section-head">
        <h2>{t("Salary")}</h2>
        <Link className="small" to="/payroll/salaries">
          {t("All salaries")}
        </Link>
      </div>
      <div className="surface">
        {current ? (
          <>
            <p>
              <strong>{formatMoney(current.gross)}</strong> {t("a month since {date}", { date: formatDate(`${current.effectiveFrom}T00:00:00`) })}
            </p>
            <p className="muted small">
              {current.lines
                .map((l) => `${name(l.componentId)?.name ?? t("Removed part")} ${name(l.componentId)?.kind === "deduction" ? "−" : ""}${formatMoney(l.amount)}`)
                .join(", ")}
            </p>
          </>
        ) : (
          <p className="muted">{t("No salary set yet.")}</p>
        )}
        {!editing && (
          <div className="form-actions">
            <button onClick={() => setEditing(true)}>{current ? t("Change salary") : t("Set salary")}</button>
          </div>
        )}
        {editing && (
          <SalaryForm
            employeeId={employeeId}
            components={components}
            start={current}
            onDone={() => {
              setEditing(false);
              load();
            }}
            onCancel={() => setEditing(false)}
          />
        )}
        {history.length > 1 || (history.length === 1 && history[0]!.effectiveFrom > today) ? (
          <ul className="history">
            {history.map((h) => (
              <li key={h.id}>
                <span>
                  {t("From {date}: {amount}", { date: `${dates.shortDay(h.effectiveFrom)} ${h.effectiveFrom.slice(0, 4)}`, amount: formatMoney(h.gross) })}
                  {h.note && <span className="muted"> ({h.note})</span>}
                </span>
                {can("owner", "admin") && (
                  <button
                    className="linkish danger"
                    onClick={() =>
                      void api(`/api/employees/${employeeId}/salary/${h.id}`, { method: "DELETE" })
                        .then(load)
                        .catch((e: Error) => setError(e.message))
                    }
                  >
                    {t("Remove")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {loans.length > 0 && (
          <>
            <h3 className="legend" style={{ marginTop: "1rem" }}>
              {t("Advances and loans")}
            </h3>
            <ul className="history">
              {loans.map((l) => (
                <li key={l.id}>
                  <span>
                    {t(l.kind === "advance" ? "Advance of {amount} on {date}, {instalment} a month" : "Loan of {amount} on {date}, {instalment} a month", {
                      amount: formatMoney(l.amount),
                      date: dates.shortDay(l.givenOn),
                      instalment: formatMoney(l.instalment),
                    })}
                  </span>
                  <span className={l.remaining > 0 ? "" : "muted"}>{l.remaining > 0 ? t("{amount} owed", { amount: formatMoney(l.remaining) }) : l.closedAt ? t("Closed") : t("Paid back")}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        <ErrorNotice message={error} />
      </div>
    </section>
  );
}

function SalaryForm({
  employeeId,
  components,
  start,
  onDone,
  onCancel,
}: {
  employeeId: number;
  components: SalaryComponent[];
  start: EmployeeSalary | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const active = components.filter((c) => c.active);
  const basic = active.find((c) => c.isBasic);
  const initial = () => {
    const v: Record<number, string> = {};
    for (const c of active) {
      const existing = start?.lines.find((l) => l.componentId === c.id)?.amount;
      v[c.id] = existing !== undefined ? String(existing) : c.calc === "fixed" && !c.isBasic && c.defaultValue ? String(c.defaultValue) : "";
    }
    return v;
  };
  const [values, setValues] = useState<Record<number, string>>(initial);
  const [from, setFrom] = useState(dayKey(new Date()).slice(0, 8) + "01");
  const [gross, setGross] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setValues(initial()), [components.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Percent parts follow basic as it is typed. */
  function setBasic(v: string) {
    setValues((prev) => {
      const next = { ...prev, [basic!.id]: v };
      for (const c of active) if (c.calc === "percent_of_basic") next[c.id] = v ? String(Math.round((Number(v) * c.defaultValue) / 100)) : "";
      return next;
    });
  }

  /** Split a gross amount: fixed parts stay, the rest is basic plus the percent parts. */
  function splitGross() {
    const g = Number(gross);
    if (!g || !basic) return;
    const fixed = active.filter((c) => c.kind === "earning" && !c.isBasic && c.calc === "fixed").reduce((s, c) => s + Number(values[c.id] || 0), 0);
    const pct = active.filter((c) => c.kind === "earning" && c.calc === "percent_of_basic").reduce((s, c) => s + c.defaultValue, 0);
    const b = Math.round((g - fixed) / (1 + pct / 100));
    if (b <= 0) return setError(t("The gross is less than the fixed allowances."));
    setError(null);
    setBasic(String(b));
  }

  const lines: SalaryLine[] = active.map((c) => ({ componentId: c.id, amount: Number(values[c.id] || 0) })).filter((l) => l.amount > 0);
  const total = lines.reduce((s, l) => (active.find((c) => c.id === l.componentId)?.kind === "earning" ? s + l.amount : s), 0);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/api/employees/${employeeId}/salary`, { method: "POST", body: { effectiveFrom: from, lines, note: note || undefined } });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form onSubmit={save} style={{ marginTop: "1rem" }}>
      <div className="inline-form" style={{ marginBottom: "1rem" }}>
        <div className="field">
          <label htmlFor="s-gross">{t("Split a gross amount")}</label>
          <input id="s-gross" type="number" min={0} step="any" value={gross} onChange={(e) => setGross(e.target.value)} placeholder={t("e.g. 25000")} />
        </div>
        <button type="button" onClick={splitGross}>
          {t("Split")}
        </button>
        <span className="muted small">{t("Keeps the fixed allowances and works out basic and house rent from what is left.")}</span>
      </div>
      <div className="form-grid">
        {active.map((c) => (
          <div className="field" key={c.id}>
            <label htmlFor={`s-c${c.id}`}>
              {c.name}
              {c.kind === "deduction" && ` ${t("(taken off)")}`}
            </label>
            <input
              id={`s-c${c.id}`}
              type="number"
              min={0}
              step="any"
              required={c.isBasic}
              value={values[c.id] ?? ""}
              onChange={(e) => (c.isBasic ? setBasic(e.target.value) : setValues((v) => ({ ...v, [c.id]: e.target.value })))}
            />
            {c.calc === "percent_of_basic" && <span className="hint">{t("{n}% of basic", { n: c.defaultValue })}</span>}
          </div>
        ))}
      </div>
      <div className="form-grid" style={{ marginTop: "1rem" }}>
        <div className="field">
          <label htmlFor="s-from">{t("From")}</label>
          <input id="s-from" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
          <span className="hint">{t("Earlier months keep the old salary.")}</span>
        </div>
        <div className="field">
          <label htmlFor="s-note">{t("Note")}</label>
          <input id="s-note" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("e.g. Yearly increment")} />
        </div>
      </div>
      <div className="form-actions">
        <button className="primary" type="submit">
          {t("Save salary of {amount}", { amount: formatMoney(total) })}
        </button>
        <button type="button" className="quiet" onClick={onCancel}>
          {t("Cancel")}
        </button>
      </div>
      <ErrorNotice message={error} />
    </form>
  );
}

/* ------------------------------------------------------------------ */
/* Advances and loans                                                   */
/* ------------------------------------------------------------------ */

export function LoansPage() {
  const t = useT();
  const dates = useDates();
  const access = usePayrollAccess();
  const [loans, setLoans] = useState<Loan[] | null>(null);
  const [people, setPeople] = useState<Employee[]>([]);
  const [form, setForm] = useState({ employeeId: "", kind: "advance", amount: "", instalment: "", givenOn: dayKey(new Date()), startMonth: thisMonth(), note: "" });
  const [closing, setClosing] = useState<{ id: number; note: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const load = useCallback(() => {
    api<Loan[]>("/api/payroll/loans")
      .then(setLoans)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    if (!access) return;
    load();
    api<Employee[]>("/api/employees").then(setPeople).catch(() => undefined);
  }, [access, load]);

  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api("/api/payroll/loans", {
        method: "POST",
        body: { ...form, employeeId: Number(form.employeeId), amount: Number(form.amount), instalment: Number(form.instalment), note: form.note || undefined },
      });
      setForm((f) => ({ ...f, employeeId: "", amount: "", instalment: "", note: "" }));
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function close(e: FormEvent) {
    e.preventDefault();
    if (!closing) return;
    try {
      await api(`/api/payroll/loans/${closing.id}/close`, { method: "POST", body: { note: closing.note } });
      setClosing(null);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (access === false) return <NoAccess />;
  const months = form.amount && form.instalment ? Math.ceil(Number(form.amount) / Number(form.instalment)) : 0;
  return (
    <>
      <PayrollNav />
      <div className="page-head">
        <div>
          <h1>{t("Advances and loans")}</h1>
          <p>{t("Money paid ahead of salary. Each month's payroll takes an instalment until it is paid back.")}</p>
        </div>
      </div>
      <form className="surface" onSubmit={add}>
        <h2 style={{ marginBottom: "1rem" }}>{t("Give an advance or loan")}</h2>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="ln-emp">{t("Employee")}</label>
            <select id="ln-emp" required value={form.employeeId} onChange={set("employeeId")}>
              <option value="">{t("Choose a person")}</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nameEn} ({p.code})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ln-kind">{t("Kind")}</label>
            <select id="ln-kind" value={form.kind} onChange={set("kind")}>
              <option value="advance">{t("Salary advance")}</option>
              <option value="loan">{t("Loan")}</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="ln-amount">{t("Amount")}</label>
            <input id="ln-amount" type="number" min={1} step="any" required value={form.amount} onChange={set("amount")} />
          </div>
          <div className="field">
            <label htmlFor="ln-inst">{t("Taken each month")}</label>
            <input id="ln-inst" type="number" min={1} step="any" required value={form.instalment} onChange={set("instalment")} />
            {months > 0 && <span className="hint">{months === 1 ? t("Paid back in 1 month.") : t("Paid back in {n} months.", { n: months })}</span>}
          </div>
          <div className="field">
            <label htmlFor="ln-given">{t("Given on")}</label>
            <input id="ln-given" type="date" required value={form.givenOn} onChange={set("givenOn")} />
          </div>
          <div className="field">
            <label htmlFor="ln-start">{t("First instalment in")}</label>
            <input id="ln-start" type="month" required value={form.startMonth} onChange={set("startMonth")} />
          </div>
        </div>
        <div className="field" style={{ marginTop: "1rem" }}>
          <label htmlFor="ln-note">{t("Note")}</label>
          <input id="ln-note" maxLength={300} value={form.note} onChange={set("note")} placeholder={t("Optional")} />
        </div>
        <div className="form-actions">
          <button className="primary" type="submit">
            {t("Save")}
          </button>
        </div>
      </form>
      <ErrorNotice message={error} />
      <section className="section">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t("Employee")}</th>
                <th>{t("Given")}</th>
                <th className="num">{t("Amount")}</th>
                <th className="num">{t("Each month")}</th>
                <th className="num">{t("Paid back")}</th>
                <th className="num">{t("Still owed")}</th>
                <th>
                  <span className="visually-hidden">{t("Actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {loans?.length === 0 && (
                <tr>
                  <td colSpan={7} className="empty">
                    {t("No advances or loans.")}
                  </td>
                </tr>
              )}
              {loans?.map((l) => (
                <tr key={l.id}>
                  <td>
                    <Link className="row-link" to={`/employees/${l.employeeId}?tab=pay`}>
                      {l.employeeName}
                    </Link>
                    <div className="muted small">
                      {l.kind === "advance" ? t("Salary advance") : t("Loan")}
                      {l.note && `: ${l.note}`}
                    </div>
                  </td>
                  <td className="small nowrap">
                    {dates.shortDay(l.givenOn)}
                    <div className="muted">{t("from {month}", { month: dates.monthLabel(l.startMonth) })}</div>
                  </td>
                  <td className="num">{formatMoney(l.amount)}</td>
                  <td className="num">{formatMoney(l.instalment)}</td>
                  <td className="num">{formatMoney(l.repaid)}</td>
                  <td className="num">
                    {l.closedAt ? <span className="muted">{t("Closed")}{l.closedNote ? `: ${l.closedNote}` : ""}</span> : l.remaining > 0 ? <strong>{formatMoney(l.remaining)}</strong> : <span className="muted">{t("Paid back")}</span>}
                  </td>
                  <td className="actions">
                    {!l.closedAt && l.remaining > 0 &&
                      (closing?.id === l.id ? (
                        <form className="inline-form" onSubmit={close}>
                          <input aria-label={t("Why")} required minLength={3} placeholder={t("Why, e.g. paid in cash")} value={closing.note} onChange={(e) => setClosing({ id: l.id, note: e.target.value })} />
                          <button type="submit">{t("Close")}</button>
                        </form>
                      ) : (
                        <button className="quiet" onClick={() => setClosing({ id: l.id, note: "" })}>
                          {t("Close")}
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">{t("Instalments count as paid once their month's payroll is made final.")}</p>
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Settings                                                             */
/* ------------------------------------------------------------------ */

export function PayrollSettingsPage() {
  const t = useT();
  const access = usePayrollAccess();
  const { can } = useAuth();
  const manager = can("owner", "admin");
  const [settings, setSettings] = useState<PayrollSettings | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { components, reload } = useComponents();

  useEffect(() => {
    if (!access) return;
    api<PayrollSettings>("/api/payroll/settings")
      .then(setSettings)
      .catch((e: Error) => setError(e.message));
  }, [access]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setError(null);
    setSaved(null);
    try {
      const { currency, dayBasis, absenceBase, deductAbsence, latesPerDayDeduction, overtimeDivisor, overtimeMultiplier, pfEmployeePercent, pfEmployerPercent, roundTo, hrCanSeePayroll } = settings;
      setSettings(
        await api<PayrollSettings>("/api/payroll/settings", {
          method: "PATCH",
          body: { currency, dayBasis, absenceBase, deductAbsence, latesPerDayDeduction, overtimeDivisor, overtimeMultiplier, pfEmployeePercent, pfEmployerPercent, roundTo, hrCanSeePayroll },
        }),
      );
      setSaved(t("Saved. Draft months use the new settings when recalculated."));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (access === false) return <NoAccess />;
  if (!settings) return <ErrorNotice message={error} />;
  const set = <K extends keyof PayrollSettings>(k: K, v: PayrollSettings[K]) => setSettings((s) => (s ? { ...s, [k]: v } : s));
  const num = (k: keyof PayrollSettings) => (e: { target: { value: string } }) => set(k, Number(e.target.value) as never);
  const perDay = settings.dayBasis === "fixed30" ? "30" : settings.dayBasis === "calendar" ? t("the days in the month") : t("the month's working days");

  return (
    <>
      <PayrollNav />
      <div className="page-head">
        <div>
          <h1>{t("Payroll settings")}</h1>
          <p>{t("How pay is worked out. The starting values are common in Bangladesh; have your accountant check them against your policy and the law.")}</p>
        </div>
      </div>
      <form className="surface" onSubmit={save}>
        <fieldset className="plain" disabled={!manager}>
          {!manager && <p className="muted small">{t("Only owners and admins can change these.")}</p>}
          <h2 className="legend">{t("Absence")}</h2>
          <label className="check">
            <input type="checkbox" checked={settings.deductAbsence} onChange={(e) => set("deductAbsence", e.target.checked)} />
            <span>{t("Take a day's pay off for each absent day and each day of unpaid leave")}</span>
          </label>
          <div className="form-grid" style={{ marginTop: "0.75rem" }}>
            <div className="field">
              <label htmlFor="ps-base">{t("A day's pay is")}</label>
              <select id="ps-base" value={settings.absenceBase} onChange={(e) => set("absenceBase", e.target.value as PayrollSettings["absenceBase"])}>
                <option value="basic">{t("Basic salary")}</option>
                <option value="gross">{t("Gross salary")}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="ps-days">{t("Divided by")}</label>
              <select id="ps-days" value={settings.dayBasis} onChange={(e) => set("dayBasis", e.target.value as PayrollSettings["dayBasis"])}>
                <option value="fixed30">30</option>
                <option value="calendar">{t("Days in the month")}</option>
                <option value="working">{t("Working days in the month")}</option>
              </select>
              <span className="hint">
                {t("One day = {base} ÷ {perDay}.", { base: t(settings.absenceBase), perDay })}
              </span>
            </div>
            <div className="field">
              <label htmlFor="ps-late">{t("Late days that cost a day's pay")}</label>
              <input
                id="ps-late"
                type="number"
                min={1}
                max={31}
                placeholder={t("Off")}
                value={settings.latesPerDayDeduction ?? ""}
                onChange={(e) => set("latesPerDayDeduction", e.target.value ? Number(e.target.value) : null)}
              />
              <span className="hint">{t("e.g. 3: every 3 late days take one day's pay. Empty: lateness is not taken off.")}</span>
            </div>
          </div>

          <h2 className="legend" style={{ marginTop: "1.5rem" }}>
            {t("Overtime")}
          </h2>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="ps-ot-div">{t("Hourly rate: basic divided by")}</label>
              <input id="ps-ot-div" type="number" min={1} step="any" value={settings.overtimeDivisor} onChange={num("overtimeDivisor")} />
              <span className="hint">{t("208 = 26 days × 8 hours.")}</span>
            </div>
            <div className="field">
              <label htmlFor="ps-ot-mul">{t("Times")}</label>
              <input id="ps-ot-mul" type="number" min={0} step="any" value={settings.overtimeMultiplier} onChange={num("overtimeMultiplier")} />
              <span className="hint">{t("The Labour Act sets twice the ordinary rate.")}</span>
            </div>
          </div>
          <p className="muted small">{t("Which hours count as overtime is set on each shift (Schedules).")}</p>

          <h2 className="legend" style={{ marginTop: "1.5rem" }}>
            {t("Provident fund")}
          </h2>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="ps-pf-e">{t("From the employee (% of basic)")}</label>
              <input id="ps-pf-e" type="number" min={0} max={50} step="any" value={settings.pfEmployeePercent} onChange={num("pfEmployeePercent")} />
            </div>
            <div className="field">
              <label htmlFor="ps-pf-c">{t("From the company (% of basic)")}</label>
              <input id="ps-pf-c" type="number" min={0} max={50} step="any" value={settings.pfEmployerPercent} onChange={num("pfEmployerPercent")} />
              <span className="hint">{t("0 for both: no provident fund.")}</span>
            </div>
          </div>

          <h2 className="legend" style={{ marginTop: "1.5rem" }}>
            {t("Other")}
          </h2>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="ps-round">{t("Round amounts to")}</label>
              <select id="ps-round" value={settings.roundTo} onChange={num("roundTo")}>
                <option value={0}>{t("Poisha (2 decimals)")}</option>
                <option value={1}>{t("Whole taka")}</option>
                <option value={10}>{t("10 taka")}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="ps-cur">{t("Currency")}</label>
              <input id="ps-cur" maxLength={8} value={settings.currency} onChange={(e) => set("currency", e.target.value)} />
            </div>
          </div>
          <label className="check" style={{ marginTop: "1rem" }}>
            <input type="checkbox" checked={settings.hrCanSeePayroll} onChange={(e) => set("hrCanSeePayroll", e.target.checked)} />
            <span>{t("HR accounts can see salaries and prepare payroll (only owners and admins can make a month final)")}</span>
          </label>
          <p className="muted small" style={{ marginTop: "1rem" }}>
            {t("Income tax is not worked out from tax slabs: enter each person's monthly tax (TDS) in their salary, as your accountant works it out.")}
          </p>
          {manager && (
            <div className="form-actions">
              <button className="primary" type="submit">
                {t("Save settings")}
              </button>
              {saved && (
                <span className="muted small" role="status">
                  {saved}
                </span>
              )}
            </div>
          )}
        </fieldset>
        <ErrorNotice message={error} />
      </form>
      <ComponentsEditor components={components} onChanged={reload} canEdit={manager} />
    </>
  );
}

function ComponentsEditor({ components, onChanged, canEdit }: { components: SalaryComponent[]; onChanged: () => void; canEdit: boolean }) {
  const t = useT();
  const [form, setForm] = useState({ name: "", code: "", kind: "earning", calc: "fixed", defaultValue: "", prorated: true });
  const [error, setError] = useState<string | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api("/api/payroll/components", {
        method: "POST",
        body: { ...form, defaultValue: Number(form.defaultValue || 0), sortOrder: components.length + 1 },
      });
      setForm({ name: "", code: "", kind: "earning", calc: "fixed", defaultValue: "", prorated: true });
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function toggle(c: SalaryComponent) {
    try {
      await api(`/api/payroll/components/${c.id}`, { method: "PATCH", body: { active: !c.active } });
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section className="section">
      <h2>{t("Salary parts")}</h2>
      <p className="muted">{t("The parts a salary is made of. New salaries start with these amounts; each person's salary can differ.")}</p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("Part")}</th>
              <th>{t("Type")}</th>
              <th>{t("Starting value")}</th>
              <th>{t("Part months")}</th>
              {canEdit && (
                <th>
                  <span className="visually-hidden">{t("Actions")}</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {components.map((c) => (
              <tr key={c.id} className={c.active ? undefined : "muted-row"}>
                <td>
                  {c.name} <span className="tag">{c.code}</span>
                  {c.isBasic && <span className="tag">{t("Basic")}</span>}
                </td>
                <td>{c.kind === "earning" ? t("Earning") : t("Deduction")}</td>
                <td>{c.calc === "percent_of_basic" ? t("{n}% of basic", { n: c.defaultValue }) : c.isBasic ? t("Per person") : formatMoney(c.defaultValue)}</td>
                <td className="small">{c.prorated ? t("Paid by days") : t("Always in full")}</td>
                {canEdit && (
                  <td className="actions">
                    {!c.isBasic && (
                      <button className="quiet" onClick={() => void toggle(c)}>
                        {c.active ? t("Switch off") : t("Switch on")}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canEdit && (
        <form className="surface" onSubmit={add} style={{ marginTop: "1rem" }}>
          <h3 className="legend">{t("Add a part")}</h3>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="c-name">{t("Name")}</label>
              <input id="c-name" required maxLength={60} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder={t("e.g. Mobile allowance")} />
            </div>
            <div className="field">
              <label htmlFor="c-code">{t("Code")}</label>
              <input id="c-code" required maxLength={12} value={form.code} onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))} placeholder={t("e.g. MOBILE")} />
            </div>
            <div className="field">
              <label htmlFor="c-kind">{t("Type")}</label>
              <select id="c-kind" value={form.kind} onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value }))}>
                <option value="earning">{t("Earning")}</option>
                <option value="deduction">{t("Deduction")}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="c-calc">{t("Amount")}</label>
              <select id="c-calc" value={form.calc} onChange={(e) => setForm((f) => ({ ...f, calc: e.target.value }))}>
                <option value="fixed">{t("Fixed amount")}</option>
                <option value="percent_of_basic">{t("Percent of basic")}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="c-val">{form.calc === "fixed" ? t("Starting amount") : t("Percent")}</label>
              <input id="c-val" type="number" min={0} step="any" value={form.defaultValue} onChange={(e) => setForm((f) => ({ ...f, defaultValue: e.target.value }))} />
            </div>
          </div>
          <label className="check" style={{ marginTop: "0.75rem" }}>
            <input type="checkbox" checked={form.prorated} onChange={(e) => setForm((f) => ({ ...f, prorated: e.target.checked }))} />
            <span>{t("Paid by days in a part month (switch off for fixed deductions such as tax)")}</span>
          </label>
          <div className="form-actions">
            <button className="primary" type="submit">
              {t("Add part")}
            </button>
          </div>
          <ErrorNotice message={error} />
        </form>
      )}
    </section>
  );
}
