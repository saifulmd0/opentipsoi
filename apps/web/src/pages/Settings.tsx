import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, type NamedItem, type PortalPunchMode, type StaffRole as Role } from "../api";
import { useAuth } from "../auth";
import { ErrorNotice, useOrg } from "../components/common";
import { NotificationsSection } from "../components/Notifications";
import { UpdatesSection } from "../components/Updates";
import { formatDate, formatTime, timeAgo } from "../format";
import { useT } from "../i18n";

type T = ReturnType<typeof useT>;

type Kind = "branches" | "departments" | "designations";
const KIND_LABEL: Record<Kind, { title: string; one: string; hint: string }> = {
  branches: { title: "Branches", one: "branch", hint: "Offices or sites. Each device belongs to one, and its employees are added to it." },
  departments: { title: "Departments", one: "department", hint: "Used to group people in lists and reports." },
  designations: { title: "Designations", one: "designation", hint: "Job titles." },
};

export function Settings() {
  const t = useT();
  const { org, reload } = useOrg();
  const { me } = useAuth();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Settings")}</h1>
          <p>{t("Company details, how your organization is structured, and who can sign in.")}</p>
        </div>
        <Link className="button" to="/help">
          {t("Setup guide (Bangla)")}
        </Link>
      </div>
      {org && <CompanySection name={org.company.name} requireTwoFactor={!!org.company.requireStaffTwoFactor} timeFormat={org.company.timeFormat ?? "12h"} onSaved={reload} />}
      {org && <PunchingSection portalPunch={org.company.portalPunch ?? "approval"} deductTimeAway={org.company.deductTimeAway ?? true} canChange={me.role !== "hr"} onSaved={reload} />}
      {org &&
        (["branches", "departments", "designations"] as Kind[]).map((k) => (
          <OrgList key={k} kind={k} items={org[k]} onChanged={reload} />
        ))}
      <TeamSection />
      <NotificationsSection />
      {me.role === "owner" && <UpdatesSection />}
      <ActivitySection />
    </>
  );
}

function CompanySection({ name, requireTwoFactor, timeFormat, onSaved }: { name: string; requireTwoFactor: boolean; timeFormat: "12h" | "24h"; onSaved: () => void }) {
  const t = useT();
  const { refresh, me } = useAuth();
  const [value, setValue] = useState(name);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api("/api/org/company", { method: "PATCH", body: { name: value } });
      setMsg(t("Saved."));
      onSaved();
      void refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <section className="section">
      <h2>{t("Company")}</h2>
      <form className="surface inline-row" onSubmit={save}>
        <div className="field grow">
          <label htmlFor="company-name">{t("Company name")}</label>
          <input id="company-name" value={value} onChange={(e) => setValue(e.target.value)} required maxLength={200} />
        </div>
        <button className="primary" type="submit" disabled={value.trim() === name}>
          {t("Save")}
        </button>
        {msg && <span className="muted small">{msg}</span>}
      </form>
      <div className="surface inline-row" style={{ marginTop: "0.75rem" }}>
        <div className="field">
          <label htmlFor="company-time-format">{t("Time format")}</label>
          <select
            id="company-time-format"
            style={{ maxWidth: "22rem" }}
            value={timeFormat}
            onChange={(e) => {
              setError(null);
              void api("/api/org/company", { method: "PATCH", body: { timeFormat: e.target.value } })
                .then(() => refresh())
                .catch((err: Error) => setError(err.message));
            }}
          >
            <option value="12h">{t("12-hour (9:30 AM, 6:15 PM)")}</option>
            <option value="24h">{t("24-hour (09:30, 18:15)")}</option>
          </select>
          <span className="hint">{t("How times are shown on every screen, in exports and in notifications, for staff and on employees' phones.")}</span>
        </div>
      </div>
      {me.role === "owner" && (
        <label className="check" style={{ marginTop: "0.75rem" }}>
          <input
            type="checkbox"
            checked={requireTwoFactor}
            onChange={(e) => {
              setError(null);
              void api("/api/org/company", { method: "PATCH", body: { requireStaffTwoFactor: e.target.checked } })
                .then(onSaved)
                .catch((err: Error) => setError(err.message));
            }}
          />
          <span>{t("Require two-step sign-in for owners, admins and HR (recommended before the site is reachable from the internet)")}</span>
        </label>
      )}
      <ErrorNotice message={error} />
    </section>
  );
}

/** How punches count: punching from the portal, and time away during the day. Owners and admins change these. */
function PunchingSection({ portalPunch, deductTimeAway, canChange, onSaved }: { portalPunch: PortalPunchMode; deductTimeAway: boolean; canChange: boolean; onSaved: () => void }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const save = (body: object) => {
    setError(null);
    void api("/api/org/company", { method: "PATCH", body })
      .then(onSaved)
      .catch((err: Error) => setError(err.message));
  };
  return (
    <section className="section">
      <h2>{t("Punches")}</h2>
      <div className="surface punch-settings">
        <div className="field">
          <label htmlFor="portal-punch">{t("Punching from the employee portal")}</label>
          <select id="portal-punch" style={{ maxWidth: "26rem" }} value={portalPunch} disabled={!canChange} onChange={(e) => save({ portalPunch: e.target.value })}>
            <option value="approval">{t("Allowed, HR approves each punch (recommended)")}</option>
            <option value="auto">{t("Allowed, counts at once")}</option>
            <option value="off">{t("Not allowed")}</option>
          </select>
          <span className="hint">{t("For when no device can be used, such as in a power cut. Employees get a Punch in / Punch out button in their portal. Each punch is marked as from the portal, with the phone's location if the employee allows it.")}</span>
        </div>
        <div className="field">
          <label htmlFor="time-away">{t("Time away during the day")}</label>
          <select id="time-away" style={{ maxWidth: "26rem" }} value={deductTimeAway ? "deduct" : "keep"} disabled={!canChange} onChange={(e) => save({ deductTimeAway: e.target.value === "deduct" })}>
            <option value="deduct">{t("Take it off the hours worked")}</option>
            <option value="keep">{t("Show it, but count first punch to last as worked")}</option>
          </select>
          <span className="hint">{t("Punches go in and out by turn. Someone who punches at 10:00, 11:00, 12:00 and 8:00 PM was away from 11:00 to 12:00.")}</span>
        </div>
      </div>
      <ErrorNotice message={error} />
    </section>
  );
}

function OrgList({ kind, items, onChanged }: { kind: Kind; items: NamedItem[]; onChanged: () => void }) {
  const t = useT();
  const label = KIND_LABEL[kind];
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      onChanged();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };

  async function add(e: FormEvent) {
    e.preventDefault();
    const ok = await run(() => api(`/api/org/${kind}`, { method: "POST", body: kind === "branches" ? { name, address: address || null } : { name } }));
    if (ok) {
      setName("");
      setAddress("");
    }
  }

  return (
    <section className="section">
      <h2>{t(label.title)}</h2>
      <p className="muted small section-hint">{t(label.hint)}</p>
      <div className="table-wrap">
        <table>
          <tbody>
            {items.length === 0 && (
              <tr>
                <td className="empty" colSpan={2}>
                  {t("No {items} yet.", { items: t(label.title).toLowerCase() })}
                </td>
              </tr>
            )}
            {items.map((item) => (
              <tr key={item.id}>
                <td>
                  {editing === item.id ? (
                    <form
                      className="inline-row"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (await run(() => api(`/api/org/${kind}/${item.id}`, { method: "PATCH", body: { name: editName, address: item.address ?? null } }))) setEditing(null);
                      }}
                    >
                      <input aria-label={t("New name for {name}", { name: item.name })} value={editName} onChange={(e) => setEditName(e.target.value)} required maxLength={100} autoFocus />
                      <button className="primary" type="submit">
                        {t("Save")}
                      </button>
                      <button type="button" className="quiet" onClick={() => setEditing(null)}>
                        {t("Cancel")}
                      </button>
                    </form>
                  ) : (
                    <>
                      {item.name}
                      {item.address && <div className="muted small">{item.address}</div>}
                    </>
                  )}
                </td>
                <td className="actions">
                  {editing !== item.id &&
                    (confirmDelete === item.id ? (
                      <>
                        <span className="muted small">{t("People keep working; they just lose this {one}.", { one: t(label.one) })} </span>
                        <button className="danger" onClick={() => void run(() => api(`/api/org/${kind}/${item.id}`, { method: "DELETE" })).then(() => setConfirmDelete(null))}>
                          {t("Delete {one}", { one: t(label.one) })}
                        </button>
                        <button className="quiet" onClick={() => setConfirmDelete(null)}>
                          {t("Keep")}
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="quiet"
                          onClick={() => {
                            setEditing(item.id);
                            setEditName(item.name);
                          }}
                        >
                          {t("Rename")}
                        </button>
                        <button className="quiet danger" onClick={() => setConfirmDelete(item.id)}>
                          {t("Delete")}
                        </button>
                      </>
                    ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form className="inline-row" style={{ marginTop: "0.75rem" }} onSubmit={add}>
        <input aria-label={t("New {one} name", { one: t(label.one) })} placeholder={t("New {one}", { one: t(label.one) })} value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
        {kind === "branches" && <input aria-label={t("Branch address")} placeholder={t("Address (optional)")} value={address} onChange={(e) => setAddress(e.target.value)} maxLength={300} />}
        <button type="submit">{t("Add {one}", { one: t(label.one) })}</button>
      </form>
      <ErrorNotice message={error} />
    </section>
  );
}

interface TeamMember {
  id: number;
  email: string;
  name: string;
  role: Role;
  active: boolean;
  mustChangePassword: boolean;
  twoFactor: boolean;
  lastLoginAt: string | null;
}

const ROLE_TEXT: Record<Role, { label: string; hint: string }> = {
  owner: { label: "Owner", hint: "Everything, including other owners" },
  admin: { label: "Admin", hint: "Everything except owner accounts" },
  hr: { label: "HR", hint: "Employees, attendance, leave and devices; payroll only if allowed" },
};

function TeamSection() {
  const t = useT();
  const { me } = useAuth();
  const [team, setTeam] = useState<TeamMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ who: string; password: string } | null>(null);
  const [form, setForm] = useState({ name: "", email: "", role: "hr" as Role });
  const [editEmail, setEditEmail] = useState<{ id: number; value: string } | null>(null);

  const load = useCallback(() => {
    api<TeamMember[]>("/api/team").then(setTeam).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<void>) => {
    setError(null);
    try {
      await fn();
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const roles: Role[] = me.role === "owner" ? ["owner", "admin", "hr"] : ["admin", "hr"];

  return (
    <section className="section">
      <h2>{t("Team")}</h2>
      <p className="muted small section-hint">{t("People who can sign in to OpenTipsoi. This is separate from employees.")}</p>
      {secret && (
        <div className="notice good" role="status" style={{ marginBottom: "1rem" }}>
          {t("Temporary password for {name}:", { name: secret.who })} <strong className="secret">{secret.password}</strong>
          <div className="small">{t("Give it to them privately. It is shown only once, and they must replace it when they sign in.")}</div>
          <button className="quiet" onClick={() => setSecret(null)}>
            {t("Done")}
          </button>
        </div>
      )}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("Name")}</th>
              <th>{t("Role")}</th>
              <th>{t("Last signed in")}</th>
              <th className="num">
                <span className="visually-hidden">{t("Actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {team?.map((u) => {
              const locked = u.role === "owner" && me.role !== "owner";
              const self = u.id === me.id;
              return (
                <tr key={u.id}>
                  <td>
                    {u.name} {self && <span className="muted small">{t("(you)")}</span>}
                    {editEmail?.id === u.id ? (
                      <form
                        className="inline-row"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void run(async () => {
                            await api(`/api/team/${u.id}`, { method: "PATCH", body: { email: editEmail.value } });
                            setEditEmail(null);
                          });
                        }}
                      >
                        <input type="email" required maxLength={200} aria-label={t("New email for {name}", { name: u.name })} value={editEmail.value} onChange={(e) => setEditEmail({ id: u.id, value: e.target.value })} autoFocus />
                        <button className="primary" type="submit">
                          {t("Save")}
                        </button>
                        <button type="button" className="quiet" onClick={() => setEditEmail(null)}>
                          {t("Cancel")}
                        </button>
                      </form>
                    ) : (
                      <div className="muted small">
                        {u.email}
                        {!locked && (
                          <>
                            {" "}
                            <button type="button" className="link-button small" onClick={() => setEditEmail({ id: u.id, value: u.email })}>
                              {t("Change email")}
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    {!u.active && <div className="status blocked small">{t("Deactivated")}</div>}
                    {u.active && u.mustChangePassword && <div className="status pending small">{t("Has not chosen a password yet")}</div>}
                    {u.twoFactor && <div className="muted small">{t("Two-step sign-in on")}</div>}
                  </td>
                  <td>
                    {locked || self ? (
                      t(ROLE_TEXT[u.role].label)
                    ) : (
                      <select aria-label={t("Role of {name}", { name: u.name })} value={u.role} onChange={(e) => void run(() => api(`/api/team/${u.id}`, { method: "PATCH", body: { role: e.target.value } }))}>
                        {roles.map((r) => (
                          <option key={r} value={r}>
                            {t(ROLE_TEXT[r].label)}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td>{u.lastLoginAt ? timeAgo(u.lastLoginAt) : <span className="muted">{t("Never")}</span>}</td>
                  <td className="actions">
                    {!locked && !self && (
                      <>
                        <button
                          className="quiet"
                          onClick={() =>
                            void run(async () => {
                              const { temporaryPassword } = await api<{ temporaryPassword: string }>(`/api/team/${u.id}/reset-password`, { method: "POST" });
                              setSecret({ who: u.name, password: temporaryPassword });
                            })
                          }
                        >
                          {t("Reset password")}
                        </button>
                        {u.twoFactor && me.role === "owner" && (
                          <button className="quiet" onClick={() => void run(() => api(`/api/team/${u.id}/reset-2fa`, { method: "POST" }))} title={t("For someone who lost their phone")}>
                            {t("Turn off two-step sign-in")}
                          </button>
                        )}
                        <button className={u.active ? "quiet danger" : "quiet"} onClick={() => void run(() => api(`/api/team/${u.id}`, { method: "PATCH", body: { active: !u.active } }))}>
                          {u.active ? t("Deactivate") : t("Reactivate")}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <form
        className="surface inline-form-team"
        style={{ marginTop: "0.75rem" }}
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const { temporaryPassword } = await api<{ temporaryPassword: string }>("/api/team", { method: "POST", body: form });
            setSecret({ who: form.name, password: temporaryPassword });
            setForm({ name: "", email: "", role: "hr" });
          });
        }}
      >
        <div className="field">
          <label htmlFor="t-name">{t("Name")}</label>
          <input id="t-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={100} />
        </div>
        <div className="field">
          <label htmlFor="t-email">{t("Email")}</label>
          <input id="t-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
        </div>
        <div className="field">
          <label htmlFor="t-role">{t("Role")}</label>
          <select id="t-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
            {roles.map((r) => (
              <option key={r} value={r}>
                {t(ROLE_TEXT[r].label)}: {t(ROLE_TEXT[r].hint)}
              </option>
            ))}
          </select>
        </div>
        <button className="primary" type="submit">
          {t("Add team member")}
        </button>
      </form>
      <ErrorNotice message={error} />
    </section>
  );
}

interface ActivityRow {
  id: number;
  at: string;
  actor: string;
  action: string;
  entity: string;
  entityId: string | null;
  details: Record<string, unknown> | null;
}

const ACTION_TEXT: Record<string, string> = {
  "shift.create": "added a shift",
  "shift.update": "changed a shift",
  "shift.delete": "deleted a shift",
  "leave.request": "recorded leave",
  "leave.approve": "approved leave",
  "leave.reject": "rejected leave",
  "leave.cancel": "cancelled leave",
  "leave.withdraw": "withdrew their leave request",
  "leave.manager_approve": "approved leave as line manager",
  "leave.manager_reject": "rejected leave as line manager",
  "leave.adjust": "added to a leave balance",
  "leave.adjust_delete": "removed a leave balance change",
  "leave_type.create": "added a leave type",
  "leave_type.update": "changed a leave type",
  "leave_type.delete": "deleted a leave type",
  "salary.set": "set a salary",
  "salary.delete": "removed a salary",
  "salary_component.create": "added a salary part",
  "salary_component.update": "changed a salary part",
  "salary_component.delete": "deleted a salary part",
  "loan.create": "gave an advance or loan",
  "loan.close": "closed a loan",
  "loan.delete": "deleted a loan",
  "payroll.create": "started a month's payroll",
  "payroll.recalculate": "recalculated payroll",
  "payroll.finalize": "made a month's payroll final",
  "payroll.reopen": "reopened a month's payroll",
  "payroll.delete": "deleted a draft payroll",
  "payroll.extra": "added a bonus or deduction",
  "payroll.extra_delete": "removed a bonus or deduction",
  "payroll.hold": "held someone's pay",
  "payroll.release": "released someone's pay",
  "payroll.settings": "changed payroll settings",
  "portal.create": "created a portal account",
  "portal.reset_password": "reset a portal password",
  "portal.enable": "switched on a portal account",
  "portal.disable": "switched off a portal account",
  "portal.delete": "deleted a portal account",
  "portal.profile": "updated their contact details",
  "employee.photo": "changed an employee's photo",
  "employee.photo_delete": "removed an employee's photo",
  "employee.document": "uploaded a document",
  "employee.document_delete": "deleted a document",
  "notifications.settings": "changed alert settings",
  "notifications.test": "sent a test alert",
  "2fa.enable": "turned on two-step sign-in",
  "2fa.disable": "turned off two-step sign-in",
  "2fa.reset": "turned off someone's two-step sign-in",
  "email.change": "changed their sign-in email",
  "update.install": "installed a new version",
  "update.settings": "changed update settings",
  "backup.create": "made a database backup",
  "backup.download": "downloaded a database backup",
  "correction.create": "added a punch by hand",
  "correction.portal_punch": "punched from the portal",
  "push.subscribe": "turned on punch alerts on a device",
  setup: "set up OpenTipsoi",
  "password.change": "changed their password",
  "team.create": "added a team member",
  "team.update": "changed a team member",
  "team.reset_password": "reset a team member's password",
  "company.update": "renamed the company",
  "employee.create": "added an employee",
  "employee.update": "changed an employee",
  "employee.import": "imported employees from a device",
  "employee.push": "added an employee to devices",
  "device.approve": "approved a device",
  "device.blocked": "blocked a device",
  "device.pending": "set a device back to waiting",
  "device.update": "changed device settings",
  "device.user.set": "changed a person on a device",
  "device.user.delete": "removed a person from a device",
  "device.enroll": "started an enrollment",
};

function describe(row: ActivityRow): string {
  const text = ACTION_TEXT[row.action];
  if (text) return text;
  const [kind, verb] = row.action.split(".");
  const noun = kind === "branches" ? "branch" : kind === "departments" ? "department" : kind === "designations" ? "designation" : kind;
  return `${verb === "create" ? "added" : verb === "delete" ? "deleted" : "changed"} a ${noun}`;
}

function detailText(row: ActivityRow, t: T): string {
  const d = row.details ?? {};
  const pick = ["nameEn", "name", "email", "userId", "code", "company", "created", "kind", "resultCode", "status", "month", "type", "from", "note"]
    .filter((k) => d[k] !== undefined && d[k] !== null)
    .map((k) => `${k === "created" ? t("created") : k === "userId" ? t("device ID") : ""}${k === "created" || k === "userId" ? " " : ""}${String(d[k])}`.trim());
  const target = row.entity === "device" && row.entityId ? t("on {device}", { device: row.entityId }) : "";
  return [target, ...pick].filter(Boolean).join(", ");
}

function ActivitySection() {
  const t = useT();
  const [rows, setRows] = useState<ActivityRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<ActivityRow[]>("/api/activity?limit=50").then(setRows).catch((e: Error) => setError(e.message));
  }, []);
  return (
    <section className="section">
      <h2>{t("Activity")}</h2>
      <p className="muted small section-hint">{t("The latest 50 changes made through OpenTipsoi.")}</p>
      <ErrorNotice message={error} />
      <div className="table-wrap">
        <table>
          <tbody>
            {rows?.length === 0 && (
              <tr>
                <td className="empty">{t("Nothing yet.")}</td>
              </tr>
            )}
            {rows?.map((r) => (
              <tr key={r.id}>
                <td className="nowrap muted small">
                  {formatDate(r.at)} {formatTime(r.at)}
                </td>
                <td>
                  <strong>{r.actor.replace(/ <.*>$/, "")}</strong> {t(describe(r))}
                  {detailText(r, t) && <span className="muted"> ({detailText(r, t)})</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
