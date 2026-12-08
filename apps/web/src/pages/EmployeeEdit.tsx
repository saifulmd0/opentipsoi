import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, type Employee, type EmployeeDetail, type EmployeeDocument, type EmployeeShifts, type Shift } from "../api";
import { useAuth } from "../auth";
import { EmployeeLeave } from "./Leave";
import { EmployeeSalary, usePayrollAccess } from "./Payroll";
import { Avatar, ErrorNotice, useOrg } from "../components/common";
import { dayKey, shiftHours, shortDay, timeAgo } from "../format";
import { useT } from "../i18n";
import { useLive } from "../live";

type Notice = { tone: "good" | "error" | "waiting"; text: string } | null;

const EMPTY = {
  code: "",
  deviceUserId: "",
  nameEn: "",
  nameBn: "",
  phone: "",
  email: "",
  branchId: "",
  departmentId: "",
  designationId: "",
  joinedOn: "",
  status: "active" as "active" | "left",
  leftOn: "",
  notes: "",
  gender: "",
  dateOfBirth: "",
  confirmedOn: "",
  managerId: "",
  nationalId: "",
  presentAddress: "",
  permanentAddress: "",
  emergencyName: "",
  emergencyRelation: "",
  emergencyPhone: "",
  paymentMethod: "cash" as "cash" | "bank" | "mobile",
  bankName: "",
  bankBranch: "",
  bankAccountName: "",
  bankAccountNo: "",
  bankRoutingNo: "",
  walletProvider: "",
  walletNumber: "",
};
type Form = typeof EMPTY;
const PROFILE_TEXT = [
  "nationalId",
  "presentAddress",
  "permanentAddress",
  "emergencyName",
  "emergencyRelation",
  "emergencyPhone",
  "bankName",
  "bankBranch",
  "bankAccountName",
  "bankAccountNo",
  "bankRoutingNo",
  "walletProvider",
  "walletNumber",
] as const;

function toForm(e: EmployeeDetail): Form {
  const s = (v: string | number | null | undefined) => (v === null || v === undefined ? "" : String(v));
  return {
    gender: s(e.gender),
    dateOfBirth: s(e.dateOfBirth),
    confirmedOn: s(e.confirmedOn),
    managerId: s(e.managerId),
    paymentMethod: e.paymentMethod ?? "cash",
    ...(Object.fromEntries(PROFILE_TEXT.map((k) => [k, s(e[k])])) as Record<(typeof PROFILE_TEXT)[number], string>),
    code: e.code,
    deviceUserId: s(e.deviceUserId),
    nameEn: e.nameEn,
    nameBn: s(e.nameBn),
    phone: s(e.phone),
    email: s(e.email),
    branchId: s(e.branchId),
    departmentId: s(e.departmentId),
    designationId: s(e.designationId),
    joinedOn: s(e.joinedOn),
    status: e.status,
    leftOn: s(e.leftOn),
    notes: s(e.notes),
  };
}

function toBody(f: Form) {
  const id = (v: string) => (v ? Number(v) : null);
  return {
    code: f.code,
    deviceUserId: f.deviceUserId,
    nameEn: f.nameEn,
    nameBn: f.nameBn,
    phone: f.phone,
    email: f.email,
    branchId: id(f.branchId),
    departmentId: id(f.departmentId),
    designationId: id(f.designationId),
    joinedOn: f.joinedOn || null,
    status: f.status,
    leftOn: f.status === "left" ? f.leftOn || null : null,
    notes: f.notes,
    gender: f.gender || null,
    dateOfBirth: f.dateOfBirth || null,
    confirmedOn: f.confirmedOn || null,
    managerId: id(f.managerId),
    paymentMethod: f.paymentMethod,
    ...Object.fromEntries(PROFILE_TEXT.map((k) => [k, f[k]])),
  };
}

export function EmployeeEdit() {
  const t = useT();
  const params = useParams();
  const isNew = !params.id;
  const id = Number(params.id);
  const navigate = useNavigate();
  const { org } = useOrg();
  const [form, setForm] = useState<Form>(EMPTY);
  const [employee, setEmployee] = useState<EmployeeDetail | null>(null);
  const [people, setPeople] = useState<Employee[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [search] = useSearchParams();
  const tab = (PROFILE_TABS.find((x) => x.key === search.get("tab"))?.key ?? "profile") as ProfileTab;

  const load = useCallback(() => {
    if (isNew) return;
    api<EmployeeDetail>(`/api/employees/${id}`)
      .then((e) => {
        setEmployee(e);
        setForm(toForm(e));
      })
      .catch((e: Error) => setError(e.message));
  }, [id, isNew]);
  useEffect(load, [load]);
  useEffect(() => {
    api<Employee[]>("/api/employees").then(setPeople).catch(() => undefined);
  }, []);

  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      if (isNew) {
        const { id: newId } = await api<{ id: number }>("/api/employees", { method: "POST", body: toBody(form) });
        navigate(`/employees/${newId}`, { replace: true });
      } else {
        await api(`/api/employees/${id}`, { method: "PATCH", body: toBody(form) });
        setSaved(t("Saved."));
        load();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!isNew && !employee && !error) return <p className="muted">{t("Loading…")}</p>;

  return (
    <>
      <p className="small" style={{ marginBottom: "0.75rem" }}>
        <Link to="/employees">{t("Employees")}</Link>
      </p>
      {isNew || !employee ? (
        <div className="page-head">
          <div>
            <h1>{t("Add employee")}</h1>
          </div>
        </div>
      ) : (
        <div className="profile-head">
          {employee.photoUpdatedAt ? (
            <img className="profile-photo" src={`/api/employees/${id}/photo?v=${encodeURIComponent(employee.photoUpdatedAt)}`} alt="" />
          ) : (
            <span className="profile-photo">
              <Avatar name={employee.nameEn} />
            </span>
          )}
          <div className="profile-name">
            <h1>{employee.nameEn}</h1>
            <p>
              {employee.nameBn && <span lang="bn">{employee.nameBn}</span>}
              {[employee.designation, employee.department, employee.branch].filter(Boolean).join(", ")}
            </p>
            <div className="profile-meta">
              <span className={`tone ${employee.status === "active" ? "good" : "quiet"}`}>{employee.status === "active" ? t("Working here") : t("Has left")}</span>
              <span className="muted small">
                {employee.code}
                {employee.deviceUserId && `, ${t("device ID {id}", { id: employee.deviceUserId })}`}
                {employee.joinedOn && `, ${t("joined {date}", { date: `${shortDay(employee.joinedOn)} ${employee.joinedOn.slice(0, 4)}` })}`}
              </span>
            </div>
          </div>
          <div className="page-actions">
            <Link className="button" to={`/attendance/employees/${id}?month=${dayKey(new Date()).slice(0, 7)}`}>
              {t("Job card")}
            </Link>
            <Link className="button" to={`/leave?employeeId=${id}`}>
              {t("Record leave")}
            </Link>
          </div>
        </div>
      )}

      {!isNew && employee && <ProfileTabs tab={tab} />}

      <form className="surface" onSubmit={submit} hidden={!isNew && tab !== "profile"}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="e-name-en">{t("Name in English")}</label>
            <input id="e-name-en" value={form.nameEn} onChange={set("nameEn")} required maxLength={100} autoFocus={isNew} />
            <span className="hint">{t("Shown on devices, which cannot display Bangla.")}</span>
          </div>
          <div className="field">
            <label htmlFor="e-name-bn">{t("Name in Bangla")}</label>
            <input id="e-name-bn" lang="bn" value={form.nameBn} onChange={set("nameBn")} maxLength={100} placeholder={t("Optional")} />
          </div>
          <div className="field">
            <label htmlFor="e-code">{t("Employee number")}</label>
            <input id="e-code" value={form.code} onChange={set("code")} required maxLength={40} />
          </div>
          <div className="field">
            <label htmlFor="e-device-id">{t("Device ID")}</label>
            <input
              id="e-device-id"
              inputMode="numeric"
              maxLength={8}
              value={form.deviceUserId}
              onChange={(e) => setForm((f) => ({ ...f, deviceUserId: e.target.value.replace(/\D/g, "") }))}
              placeholder={t("e.g. same as the number")}
            />
            <span className="hint">{t("The number this person uses on every device. Up to 8 digits.")}</span>
          </div>
          <div className="field">
            <label htmlFor="e-branch">{t("Branch")}</label>
            <select id="e-branch" value={form.branchId} onChange={set("branchId")}>
              <option value="">{t("No branch")}</option>
              {org?.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <span className="hint">{t("They are added to this branch's devices.")}</span>
          </div>
          <div className="field">
            <label htmlFor="e-dept">{t("Department")}</label>
            <select id="e-dept" value={form.departmentId} onChange={set("departmentId")}>
              <option value="">{t("No department")}</option>
              {org?.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="e-desig">{t("Designation")}</label>
            <select id="e-desig" value={form.designationId} onChange={set("designationId")}>
              <option value="">{t("No designation")}</option>
              {org?.designations.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="e-joined">{t("Joined on")}</label>
            <input id="e-joined" type="date" value={form.joinedOn} onChange={set("joinedOn")} />
          </div>
          <div className="field">
            <label htmlFor="e-phone">{t("Phone")}</label>
            <input id="e-phone" type="tel" value={form.phone} onChange={set("phone")} maxLength={30} placeholder={t("Optional")} />
          </div>
          <div className="field">
            <label htmlFor="e-email">{t("Email")}</label>
            <input id="e-email" type="email" value={form.email} onChange={set("email")} maxLength={200} placeholder={t("Optional")} />
          </div>
          {!isNew && (
            <div className="field">
              <label htmlFor="e-status">{t("Status")}</label>
              <select id="e-status" value={form.status} onChange={set("status")}>
                <option value="active">{t("Working here")}</option>
                <option value="left">{t("Left the company")}</option>
              </select>
            </div>
          )}
          {form.status === "left" && (
            <div className="field">
              <label htmlFor="e-left">{t("Left on")}</label>
              <input id="e-left" type="date" value={form.leftOn} onChange={set("leftOn")} />
            </div>
          )}
        </div>
        <details className="advanced" open={isNew ? undefined : !!(form.gender || form.managerId || form.dateOfBirth)}>
          <summary>{t("Personal details")}</summary>
          <div className="form-grid" style={{ marginTop: "0.75rem" }}>
            <div className="field">
              <label htmlFor="e-gender">{t("Gender")}</label>
              <select id="e-gender" value={form.gender} onChange={set("gender")}>
                <option value="">{t("Not set")}</option>
                <option value="female">{t("Female")}</option>
                <option value="male">{t("Male")}</option>
                <option value="other">{t("Other")}</option>
              </select>
              <span className="hint">{t("Needed for maternity leave.")}</span>
            </div>
            <div className="field">
              <label htmlFor="e-dob">{t("Date of birth")}</label>
              <input id="e-dob" type="date" value={form.dateOfBirth} onChange={set("dateOfBirth")} />
            </div>
            <div className="field">
              <label htmlFor="e-confirmed">{t("Confirmed on")}</label>
              <input id="e-confirmed" type="date" value={form.confirmedOn} onChange={set("confirmedOn")} />
              <span className="hint">{t("End of probation.")}</span>
            </div>
            <div className="field">
              <label htmlFor="e-manager">{t("Line manager")}</label>
              <select id="e-manager" value={form.managerId} onChange={set("managerId")}>
                <option value="">{t("None")}</option>
                {people
                  .filter((p) => p.id !== id)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.nameEn} ({p.code})
                    </option>
                  ))}
              </select>
              <span className="hint">{t("Approves leave asked for in the portal before HR does.")}</span>
            </div>
            <div className="field">
              <label htmlFor="e-nid">{t("National ID")}</label>
              <input id="e-nid" value={form.nationalId} onChange={set("nationalId")} maxLength={40} />
            </div>
          </div>
          <div className="form-grid" style={{ marginTop: "1rem" }}>
            <div className="field">
              <label htmlFor="e-present">{t("Present address")}</label>
              <textarea id="e-present" rows={2} value={form.presentAddress} onChange={set("presentAddress")} maxLength={500} />
            </div>
            <div className="field">
              <label htmlFor="e-permanent">{t("Permanent address")}</label>
              <textarea id="e-permanent" rows={2} value={form.permanentAddress} onChange={set("permanentAddress")} maxLength={500} />
            </div>
          </div>
          <fieldset className="plain" style={{ marginTop: "1rem" }}>
            <legend className="legend">{t("Emergency contact")}</legend>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="e-em-name">{t("Name")}</label>
                <input id="e-em-name" value={form.emergencyName} onChange={set("emergencyName")} maxLength={100} />
              </div>
              <div className="field">
                <label htmlFor="e-em-rel">{t("Relation")}</label>
                <input id="e-em-rel" value={form.emergencyRelation} onChange={set("emergencyRelation")} maxLength={50} placeholder={t("e.g. Spouse")} />
              </div>
              <div className="field">
                <label htmlFor="e-em-phone">{t("Phone")}</label>
                <input id="e-em-phone" type="tel" value={form.emergencyPhone} onChange={set("emergencyPhone")} maxLength={30} />
              </div>
            </div>
          </fieldset>
        </details>

        <details className="advanced" open={isNew ? undefined : form.paymentMethod !== "cash"}>
          <summary>{t("Salary payment")}</summary>
          <div className="form-grid" style={{ marginTop: "0.75rem" }}>
            <div className="field">
              <label htmlFor="e-pay">{t("Paid by")}</label>
              <select id="e-pay" value={form.paymentMethod} onChange={set("paymentMethod")}>
                <option value="cash">{t("Cash")}</option>
                <option value="bank">{t("Bank transfer")}</option>
                <option value="mobile">{t("Mobile wallet (bKash, Nagad, Rocket)")}</option>
              </select>
            </div>
            {form.paymentMethod === "bank" && (
              <>
                <div className="field">
                  <label htmlFor="e-bank">{t("Bank")}</label>
                  <input id="e-bank" value={form.bankName} onChange={set("bankName")} maxLength={100} />
                </div>
                <div className="field">
                  <label htmlFor="e-bank-branch">{t("Branch")}</label>
                  <input id="e-bank-branch" value={form.bankBranch} onChange={set("bankBranch")} maxLength={100} />
                </div>
                <div className="field">
                  <label htmlFor="e-acc-name">{t("Account name")}</label>
                  <input id="e-acc-name" value={form.bankAccountName} onChange={set("bankAccountName")} maxLength={100} />
                </div>
                <div className="field">
                  <label htmlFor="e-acc-no">{t("Account number")}</label>
                  <input id="e-acc-no" inputMode="numeric" value={form.bankAccountNo} onChange={set("bankAccountNo")} maxLength={40} />
                </div>
                <div className="field">
                  <label htmlFor="e-routing">{t("Routing number")}</label>
                  <input id="e-routing" inputMode="numeric" value={form.bankRoutingNo} onChange={set("bankRoutingNo")} maxLength={20} />
                </div>
              </>
            )}
            {form.paymentMethod === "mobile" && (
              <>
                <div className="field">
                  <label htmlFor="e-wallet">{t("Wallet")}</label>
                  <select id="e-wallet" value={form.walletProvider} onChange={set("walletProvider")}>
                    <option value="">{t("Choose")}</option>
                    <option value="bKash">bKash</option>
                    <option value="Nagad">Nagad</option>
                    <option value="Rocket">Rocket</option>
                    <option value="Upay">Upay</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="e-wallet-no">{t("Wallet number")}</label>
                  <input id="e-wallet-no" type="tel" value={form.walletNumber} onChange={set("walletNumber")} maxLength={20} placeholder="01XXXXXXXXX" />
                </div>
              </>
            )}
          </div>
        </details>

        <div className="field" style={{ marginTop: "1rem" }}>
          <label htmlFor="e-notes">{t("Notes")}</label>
          <textarea id="e-notes" rows={2} value={form.notes} onChange={set("notes")} maxLength={2000} />
        </div>
        <div className="form-actions">
          <button className="primary" type="submit" disabled={busy}>
            {busy ? t("Saving…") : isNew ? t("Add employee") : t("Save changes")}
          </button>
          {saved && (
            <span className="muted small" role="status">
              {saved}
            </span>
          )}
        </div>
        <div style={{ marginTop: "1rem" }}>
          <ErrorNotice message={error} />
        </div>
      </form>

      {!isNew && employee && tab !== "profile" && (
        <div className="tab-panel">
          {tab === "attendance" && <EmployeeShift employeeId={id} />}
          {tab === "leave" && <EmployeeLeave employeeId={id} />}
          {tab === "pay" && <EmployeeSalary employeeId={id} />}
          {tab === "devices" && <EmployeeDevices employee={employee} onChanged={load} />}
          {tab === "documents" && <EmployeeFiles employee={employee} onChanged={load} />}
          {tab === "portal" && <EmployeePortal employee={employee} onChanged={load} />}
        </div>
      )}
    </>
  );
}

const PROFILE_TABS = [
  { key: "profile", label: "Profile" },
  { key: "attendance", label: "Shift" },
  { key: "leave", label: "Leave" },
  { key: "pay", label: "Pay" },
  { key: "devices", label: "Devices" },
  { key: "documents", label: "Photo and documents" },
  { key: "portal", label: "Portal access" },
] as const;
type ProfileTab = (typeof PROFILE_TABS)[number]["key"];

function ProfileTabs({ tab }: { tab: ProfileTab }) {
  const t = useT();
  const payroll = usePayrollAccess();
  return (
    <nav className="subnav" aria-label={t("Employee")}>
      {PROFILE_TABS.filter((x) => x.key !== "pay" || payroll).map((x) => (
        <Link key={x.key} to={x.key === "profile" ? "?" : `?tab=${x.key}`} className={tab === x.key ? "active" : undefined} aria-current={tab === x.key ? "page" : undefined} replace>
          {t(x.label)}
        </Link>
      ))}
    </nav>
  );
}

/** The employee's own sign-in to the self-service portal. */
function EmployeePortal({ employee, onChanged }: { employee: EmployeeDetail; onChanged: () => void }) {
  const t = useT();
  const [secret, setSecret] = useState<{ loginWith: string; temporaryPassword: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const account = employee.account;
  const run = async (fn: () => Promise<void>) => {
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <section className="section" id="portal">
      <div className="section-head">
        <h2>{t("Portal account")}</h2>
      </div>
      <div className="surface">
        {secret && (
          <div className="notice good" role="status" style={{ marginBottom: "1rem" }}>
            {t("{name} signs in with", { name: employee.nameEn })} <strong>{secret.loginWith}</strong> {t("and the temporary password")} <strong className="secret">{secret.temporaryPassword}</strong>
            <div className="small">{t("Give it to them privately. It is shown only once; they choose their own password when they first sign in.")}</div>
            <button className="quiet" onClick={() => setSecret(null)}>
              {t("Done")}
            </button>
          </div>
        )}
        {!account ? (
          <>
            <p className="muted">
              {t("With an account, {name} can see their attendance, ask for leave and see payslips on their phone. They sign in with", { name: employee.nameEn })}{" "}
              {employee.email ? t("their email ({email})", { email: employee.email }) : t("their employee number ({code})", { code: employee.code })}.
            </p>
            {employee.status === "active" && (
              <button
                onClick={() =>
                  void run(async () => {
                    setSecret(await api<{ loginWith: string; temporaryPassword: string }>(`/api/employees/${employee.id}/account`, { method: "POST", body: {} }));
                  })
                }
              >
                {t("Create portal account")}
              </button>
            )}
          </>
        ) : (
          <>
            <p>
              {t("Signs in with")} <strong>{account.email.endsWith(".invalid") ? employee.code : account.email}</strong>.{" "}
              {!account.active ? (
                <span className="status blocked">{t("Switched off")}</span>
              ) : account.mustChangePassword ? (
                <span className="status pending">{t("Has not signed in yet")}</span>
              ) : (
                <span className="muted">{t("Last signed in {when}.", { when: account.lastLoginAt ? timeAgo(account.lastLoginAt) : t("never") })}</span>
              )}
            </p>
            <div className="form-actions">
              <button
                onClick={() =>
                  void run(async () => {
                    setSecret(await api<{ loginWith: string; temporaryPassword: string }>(`/api/employees/${employee.id}/account/reset-password`, { method: "POST", body: {} }));
                  })
                }
              >
                {t("Reset password")}
              </button>
              <button className="quiet" onClick={() => void run(() => api(`/api/employees/${employee.id}/account`, { method: "PATCH", body: { active: !account.active } }))}>
                {account.active ? t("Switch off") : t("Switch on")}
              </button>
              <button
                className="quiet danger"
                onClick={() => {
                  if (!confirm) return setConfirm(true);
                  setConfirm(false);
                  void run(() => api(`/api/employees/${employee.id}/account`, { method: "DELETE" }));
                }}
              >
                {confirm ? t("Click again to delete") : t("Delete account")}
              </button>
            </div>
          </>
        )}
        <ErrorNotice message={error} />
      </div>
    </section>
  );
}

/** Read a picked file as base64, without the data: prefix. */
function readBase64(file: File, failText = "Could not read the file."): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new Error(failText));
    reader.readAsDataURL(file);
  });
}

const sizeLabel = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Photo and documents (certificates, NID copy, contract). */
function EmployeeFiles({ employee, onChanged }: { employee: EmployeeDetail; onChanged: () => void }) {
  const t = useT();
  const { can } = useAuth();
  const [docs, setDocs] = useState<EmployeeDocument[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const loadDocs = useCallback(() => {
    api<EmployeeDocument[]>(`/api/employees/${employee.id}/documents`).then(setDocs).catch(() => undefined);
  }, [employee.id]);
  useEffect(loadDocs, [loadDocs]);

  async function upload(file: File | undefined, kind: "photo" | "document") {
    if (!file) return;
    setError(null);
    const limit = kind === "photo" ? 2 : 8;
    if (file.size > limit * 1024 * 1024) return setError(t("That file is {size}. The limit is {limit} MB.", { size: sizeLabel(file.size), limit }));
    setBusy(true);
    try {
      const data = await readBase64(file, t("Could not read the file."));
      if (kind === "photo") await api(`/api/employees/${employee.id}/photo`, { method: "PUT", body: { data } });
      else await api(`/api/employees/${employee.id}/documents`, { method: "POST", body: { name: file.name, data } });
      if (kind === "photo") onChanged();
      else loadDocs();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeDoc(docId: number) {
    if (confirmId !== docId) return setConfirmId(docId);
    setConfirmId(null);
    try {
      await api(`/api/employees/${employee.id}/documents/${docId}`, { method: "DELETE" });
      loadDocs();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section className="section">
      <div className="section-head">
        <h2>{t("Photo and documents")}</h2>
      </div>
      <div className="surface files">
        <div className="photo-box">
          {employee.photoUpdatedAt ? (
            <img src={`/api/employees/${employee.id}/photo?v=${encodeURIComponent(employee.photoUpdatedAt)}`} alt={t("Photo of {name}", { name: employee.nameEn })} width={112} height={140} />
          ) : (
            <div className="photo-empty" aria-hidden="true">
              {employee.nameEn.slice(0, 1)}
            </div>
          )}
          <label className="button small-button">
            {employee.photoUpdatedAt ? t("Change photo") : t("Add photo")}
            <input type="file" accept="image/jpeg,image/png,image/webp" className="visually-hidden" disabled={busy} onChange={(e) => void upload(e.target.files?.[0], "photo")} />
          </label>
        </div>
        <div className="docs">
          {docs.length === 0 ? (
            <p className="muted">{t("No documents yet. Keep copies of the NID, certificates and the appointment letter here.")}</p>
          ) : (
            <ul className="history">
              {docs.map((d) => (
                <li key={d.id}>
                  <a href={`/api/employees/${employee.id}/documents/${d.id}`}>{d.name}</a>
                  <span className="muted">
                    {sizeLabel(d.size)}, {d.uploadedBy}
                    {can("owner", "admin") && (
                      <>
                        {" "}
                        <button className="linkish danger" onClick={() => void removeDoc(d.id)}>
                          {confirmId === d.id ? t("Click again to delete") : t("Delete")}
                        </button>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <label className="button" style={{ marginTop: "0.75rem" }}>
            {busy ? t("Uploading…") : t("Upload a document")}
            <input
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx"
              className="visually-hidden"
              disabled={busy}
              onChange={(e) => {
                void upload(e.target.files?.[0], "document");
                e.target.value = "";
              }}
            />
          </label>
          <p className="muted small">{t("PDF, photos or Word and Excel files, up to 8 MB each.")}</p>
        </div>
      </div>
      <ErrorNotice message={error} />
    </section>
  );
}

function EmployeeDevices({ employee, onChanged }: { employee: EmployeeDetail; onChanged: () => void }) {
  const t = useT();
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  useLive((e) => {
    if (e.type === "users" || e.type === "devices") onChanged();
  }, [onChanged]);

  const who = employee.nameEn;

  async function addTo(serials?: string[]) {
    setBusy("add");
    setNotice(null);
    try {
      const { results } = await api<{ results: { serial: string; ok: boolean; error?: string }[] }>(`/api/employees/${employee.id}/push`, {
        method: "POST",
        body: serials ? { serials } : {},
      });
      const failed = results.filter((r) => !r.ok);
      setNotice(
        failed.length === 0
          ? {
              tone: "good",
              text:
                results.length === 1
                  ? t("Added {name} to the device. Enroll a fingerprint, face or card next.", { name: who })
                  : t("Added {name} to {n} devices. Enroll a fingerprint, face or card next.", { name: who, n: results.length }),
            }
          : { tone: "error", text: failed.map((f) => `${f.serial}: ${f.error}`).join(" ") },
      );
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function enroll(serial: string, kind: "finger" | "face" | "card", fingers: number) {
    setBusy(`${serial}:${kind}`);
    setNotice({ tone: "waiting", text: t("Starting enrollment…") });
    const what = kind === "finger" ? t("place a finger on the sensor") : kind === "face" ? t("look at the camera") : t("tap their card");
    try {
      const { resultCode } = await api<{ resultCode: string }>(`/api/devices/${encodeURIComponent(serial)}/users/${employee.deviceUserId}/enroll`, {
        method: "POST",
        body: kind === "finger" ? { kind, fingerNo: Math.min(fingers, 9) } : { kind },
      });
      setNotice(
        resultCode === "Success"
          ? { tone: "waiting", text: t("The device is ready. Ask {name} to {action} now and follow the screen.", { name: who, action: what }) }
          : resultCode === "MenuProcessing"
            ? { tone: "error", text: t("Someone is using the device's menu. Press ESC on the device until it shows the clock, then try again.") }
            : { tone: "error", text: t("The device could not start enrollment ({code}).", { code: resultCode }) },
      );
    } catch (e) {
      setNotice({ tone: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function remove(serial: string) {
    setConfirmRemove(null);
    setBusy(`${serial}:remove`);
    try {
      await api(`/api/devices/${encodeURIComponent(serial)}/users/${employee.deviceUserId}`, { method: "DELETE" });
      setNotice({ tone: "good", text: t("Removed {name} and their fingerprints, face and card from the device.", { name: who }) });
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const missing = employee.devices.filter((d) => d.expected && !d.onDevice);
  // Copy fingerprints and face from a device that has them to devices that do not.
  const source = employee.devices.find((d) => d.online && d.onDevice && (d.fingers > 0 || d.face));
  const copyTargets = source
    ? employee.devices.filter((d) => d.serial !== source.serial && d.online && (d.expected || d.onDevice) && (d.fingers < source.fingers || (source.face && !d.face)))
    : [];

  async function copyBiometrics() {
    if (!source) return;
    setBusy("copy");
    setNotice({ tone: "waiting", text: t("Copying from {device}…", { device: source.name ?? source.serial }) });
    try {
      const res = await api<{ fingers: number; face: boolean; results: { serial: string; ok: boolean; error?: string }[] }>(`/api/employees/${employee.id}/copy-biometrics`, {
        method: "POST",
        body: { from: source.serial, to: copyTargets.map((d) => d.serial) },
      });
      const failed = res.results.filter((r) => !r.ok);
      const what = [res.fingers ? (res.fingers === 1 ? t("1 fingerprint") : t("{n} fingerprints", { n: res.fingers })) : "", res.face ? t("face") : ""].filter(Boolean).join(` ${t("and")} `);
      setNotice(
        failed.length === 0
          ? {
              tone: "good",
              text:
                res.results.length === 1
                  ? t("Copied {what} to the other device. {name} can punch there now.", { what, name: who })
                  : t("Copied {what} to {n} devices. {name} can punch there now.", { what, n: res.results.length, name: who }),
            }
          : { tone: "error", text: failed.map((f) => `${f.serial}: ${f.error}`).join(" ") },
      );
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="section">
      <div className="section-head">
        <div>
          <h2>{t("Devices")}</h2>
          <p className="muted small">
            {employee.deviceUserId ? t("Device ID {id}.", { id: employee.deviceUserId }) : t("Give this employee a device ID to put them on devices.")}{" "}
            {employee.branch ? t("Expected on {branch}'s devices.", { branch: employee.branch }) : t("No branch chosen.")}
          </p>
        </div>
        <div className="page-actions">
          {source && copyTargets.length > 0 && employee.status === "active" && (
            <button disabled={busy !== null} onClick={() => void copyBiometrics()} title={t("Read from {device}, no need to enroll again", { device: source.name ?? source.serial })}>
              {copyTargets.length === 1
                ? t("Copy fingerprints and face to {device}", { device: copyTargets[0]!.name ?? copyTargets[0]!.serial })
                : t("Copy fingerprints and face to {n} devices", { n: copyTargets.length })}
            </button>
          )}
          {missing.length > 0 && employee.status === "active" && employee.deviceUserId && (
            <button className="primary" disabled={busy !== null || missing.every((d) => !d.online)} onClick={() => addTo()}>
              {missing.length === 1 ? t("Add to device") : t("Add to {n} devices", { n: missing.length })}
            </button>
          )}
        </div>
      </div>
      {notice && (
        <p className={`notice ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"} style={{ marginBottom: "1rem" }}>
          {notice.text}
        </p>
      )}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("Device")}</th>
              <th>{t("On the device")}</th>
              <th>{t("Can punch with")}</th>
              <th className="num">
                <span className="visually-hidden">{t("Actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {employee.devices.length === 0 && (
              <tr>
                <td colSpan={4} className="empty">
                  {employee.branch ? t("No device is assigned to this branch yet. Set a device's branch on its page.") : t("Not on any device.")}
                </td>
              </tr>
            )}
            {employee.devices.map((d) => {
              const creds = [d.fingers ? (d.fingers === 1 ? t("1 fingerprint") : t("{n} fingerprints", { n: d.fingers })) : null, d.face ? t("Face") : null, d.card ? t("Card {card}", { card: d.card }) : null].filter(Boolean) as string[];
              const leftButOn = employee.status === "left" && d.onDevice;
              return (
                <tr key={d.serial}>
                  <td>
                    <Link to={`/devices/${encodeURIComponent(d.serial)}`} className="row-link">
                      {d.name || d.serial}
                    </Link>
                    <div className="small">{d.online ? <span className="status online">{t("Online")}</span> : <span className="status">{t("Offline")}</span>}</div>
                  </td>
                  <td>
                    {d.onDevice ? (
                      <>
                        {t("Yes")}
                        {d.nameOnDevice && d.nameOnDevice !== employee.nameEn.slice(0, 24) && <div className="muted small">{t("as “{name}”", { name: d.nameOnDevice })}</div>}
                        {leftButOn && <div className="status blocked small">{t("Has left; remove from device")}</div>}
                      </>
                    ) : (
                      <span className="status pending">{t("Missing")}</span>
                    )}
                  </td>
                  <td>
                    <div className="creds">
                      {creds.map((c) => (
                        <span key={c} className="cred">
                          {c}
                        </span>
                      ))}
                      {d.onDevice && creds.length === 0 && <span className="muted small">{t("Nothing enrolled yet")}</span>}
                    </div>
                  </td>
                  <td className="actions">
                    {!d.onDevice && d.expected && (
                      <button className="quiet" disabled={!d.online || busy !== null} onClick={() => addTo([d.serial])}>
                        {t("Add")}
                      </button>
                    )}
                    {d.onDevice && employee.status === "active" && (
                      <>
                        <button className="quiet" disabled={!d.online || busy !== null} onClick={() => enroll(d.serial, "finger", d.fingers)}>
                          {t("Add fingerprint")}
                        </button>
                        <button className="quiet" disabled={!d.online || busy !== null} onClick={() => enroll(d.serial, "face", d.fingers)}>
                          {t("Add face")}
                        </button>
                        <button className="quiet" disabled={!d.online || busy !== null} onClick={() => enroll(d.serial, "card", d.fingers)}>
                          {t("Add card")}
                        </button>
                      </>
                    )}
                    {d.onDevice &&
                      (confirmRemove === d.serial ? (
                        <>
                          <button className="danger" onClick={() => remove(d.serial)}>
                            {t("Remove from device")}
                          </button>
                          <button className="quiet" onClick={() => setConfirmRemove(null)}>
                            {t("Keep")}
                          </button>
                        </>
                      ) : (
                        <button className="quiet danger" disabled={!d.online || busy !== null} onClick={() => setConfirmRemove(d.serial)}>
                          {t("Remove")}
                        </button>
                      ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function EmployeeShift({ employeeId }: { employeeId: number }) {
  const t = useT();
  const [data, setData] = useState<EmployeeShifts | null>(null);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [shiftId, setShiftId] = useState("");
  const [from, setFrom] = useState(dayKey(new Date()));
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<EmployeeShifts>(`/api/employees/${employeeId}/shifts`)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, [employeeId]);
  useEffect(load, [load]);
  useEffect(() => {
    api<Shift[]>("/api/shifts").then(setShifts).catch(() => undefined);
  }, []);

  async function change(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    setError(null);
    try {
      await api(`/api/employees/${employeeId}/shifts`, { method: "POST", body: { shiftId: Number(shiftId), from } });
      setMsg(t("Saved. Days from {date} use the new shift; earlier days keep the old one.", { date: shortDay(from) }));
      setShiftId("");
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function undo(assignmentId: number) {
    setError(null);
    try {
      await api(`/api/employees/${employeeId}/shifts/${assignmentId}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const today = dayKey(new Date());
  return (
    <section className="section">
      <div className="section-head">
        <h2>{t("Shift")}</h2>
        <Link className="small" to="/schedules">
          {t("All shifts")}
        </Link>
      </div>
      <div className="surface">
        {data?.current && (
          <p>
            <strong>{data.current.name}</strong> {shiftHours(data.current, t("next day"))}
            <span className="muted">
              {data.current.isDefault ? `, ${t("the company's default shift")}` : data.current.from ? `, ${t("since {date}", { date: shortDay(data.current.from) })}` : ""}
            </span>
          </p>
        )}
        {data && data.history.length > 0 && (
          <ul className="history">
            {data.history.map((h) => (
              <li key={h.id}>
                <span>
                  {t("From {date}", { date: shortDay(h.from) })}: {h.name} {shiftHours(h, t("next day"))}
                  {h.from > today && <span className="tag">{t("Upcoming")}</span>}
                </span>
                <button className="quiet small" onClick={() => void undo(h.id)}>
                  {t("Undo")}
                </button>
              </li>
            ))}
          </ul>
        )}
        <form className="inline-row" style={{ marginTop: "1rem" }} onSubmit={change}>
          <div className="field grow">
            <label htmlFor="es-shift">{t("Change to")}</label>
            <select id="es-shift" required value={shiftId} onChange={(e) => setShiftId(e.target.value)}>
              <option value="">{t("Choose a shift")}</option>
              {shifts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({shiftHours(s, t("next day"))})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="es-from">{t("From")}</label>
            <input id="es-from" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <button type="submit">{t("Change shift")}</button>
        </form>
        {msg && (
          <p className="notice good" role="status" style={{ marginTop: "0.75rem" }}>
            {msg}
          </p>
        )}
        <div style={{ marginTop: error ? "0.75rem" : 0 }}>
          <ErrorNotice message={error} />
        </div>
      </div>
    </section>
  );
}
