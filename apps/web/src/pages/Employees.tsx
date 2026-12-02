import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, type Employee } from "../api";
import { ErrorNotice, useDevices, useOrg, Avatar } from "../components/common";
import { deviceName } from "../format";
import { useT } from "../i18n";
import { useLive } from "../live";

interface DevicePeople {
  notEmployees: number;
}

function Enrollment({ e }: { e: Employee }) {
  const t = useT();
  if (!e.deviceUserId) return <span className="muted small">{t("No device ID")}</span>;
  const en = e.enrollment;
  if (!en) return <span className="muted small">{t("Not on a device yet")}</span>;
  const parts = [en.fingers ? (en.fingers === 1 ? t("1 fingerprint") : t("{n} fingerprints", { n: en.fingers })) : null, en.face ? t("Face") : null, en.card ? t("Card") : null].filter(Boolean);
  return (
    <div className="creds">
      {parts.length ? parts.map((p) => <span key={p} className="cred">{p}</span>) : <span className="muted small">{t("On device, nothing enrolled")}</span>}
    </div>
  );
}

export function Employees() {
  const t = useT();
  const navigate = useNavigate();
  const { org } = useOrg();
  const { devices } = useDevices();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"active" | "left" | "all">("active");
  const [branchId, setBranchId] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [list, setList] = useState<Employee[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unmatched, setUnmatched] = useState<{ serial: string; name: string; count: number }[]>([]);

  const query = useMemo(() => {
    const p = new URLSearchParams({ status });
    if (search.trim()) p.set("search", search.trim());
    if (branchId) p.set("branchId", branchId);
    if (departmentId) p.set("departmentId", departmentId);
    return p.toString();
  }, [search, status, branchId, departmentId]);

  const [version, setVersion] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => {
      api<Employee[]>(`/api/employees?${query}`)
        .then((l) => {
          setList(l);
          setError(null);
        })
        .catch((e: Error) => setError(e.message));
    }, 200);
    return () => clearTimeout(timer);
  }, [query, version]);
  useLive((e) => {
    if (e.type === "users") setVersion((v) => v + 1);
  }, []);

  // People enrolled on devices who are not employees yet.
  useEffect(() => {
    const approved = (devices ?? []).filter((d) => d.status === "approved");
    Promise.all(
      approved.map((d) =>
        api<DevicePeople>(`/api/devices/${encodeURIComponent(d.serial)}/people`).then((p) => ({ serial: d.serial, name: deviceName(d), count: p.notEmployees })),
      ),
    )
      .then((r) => setUnmatched(r.filter((x) => x.count > 0)))
      .catch(() => undefined);
  }, [devices, version]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Employees")}</h1>
          <p>{t("Everyone whose attendance OpenTipsoi tracks. Each person uses one device ID on every device.")}</p>
        </div>
        <div className="page-actions">
          <Link className="button" to="/employees/import">
            {t("Import from Excel")}
          </Link>
          <Link className="button primary" to="/employees/new">
            {t("Add employee")}
          </Link>
        </div>
      </div>

      {unmatched.map((u) => (
        <p key={u.serial} className="notice waiting" style={{ marginBottom: "1rem" }}>
          {u.count === 1 ? t("1 person enrolled on") : t("{n} people enrolled on", { n: u.count })} <strong>{u.name}</strong> {u.count === 1 ? t("is not an employee yet.") : t("are not an employee yet.")}{" "}
          <Link to={`/devices/${encodeURIComponent(u.serial)}`}>{t("Review and import")}</Link>
        </p>
      ))}

      <div className="filters">
        <div className="field">
          <label htmlFor="f-search">{t("Search")}</label>
          <input id="f-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("Name, number, device ID or phone")} />
        </div>
        <div className="field">
          <label htmlFor="f-status">{t("Status")}</label>
          <select id="f-status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="active">{t("Working here")}</option>
            <option value="left">{t("Has left")}</option>
            <option value="all">{t("Everyone")}</option>
          </select>
        </div>
        {org && org.branches.length > 0 && (
          <div className="field">
            <label htmlFor="f-branch">{t("Branch")}</label>
            <select id="f-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">{t("All branches")}</option>
              {org.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {org && org.departments.length > 0 && (
          <div className="field">
            <label htmlFor="f-dept">{t("Department")}</label>
            <select id="f-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">{t("All departments")}</option>
              {org.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <ErrorNotice message={error} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("Name")}</th>
              <th>{t("Number")}</th>
              <th className="num">{t("Device ID")}</th>
              <th>{t("Department")}</th>
              <th>{t("Can punch with")}</th>
            </tr>
          </thead>
          <tbody>
            {list?.length === 0 && (
              <tr>
                <td colSpan={5} className="empty">
                  {search || branchId || departmentId || status !== "active" ? t("No employees match these filters.") : t("No employees yet. Add one, or import the people already on a device.")}
                </td>
              </tr>
            )}
            {list?.map((e) => (
              <tr key={e.id} className="clickable" onClick={() => navigate(`/employees/${e.id}`)}>
                <td>
                  <div className="person">
                    <Avatar name={e.nameEn} />
                    <div>
                      <Link to={`/employees/${e.id}`} onClick={(ev) => ev.stopPropagation()} className="row-link">
                        {e.nameEn}
                      </Link>
                      {e.nameBn && <div className="muted small">{e.nameBn}</div>}
                      {e.status === "left" && <div className="status blocked small">{t("Has left")}</div>}
                    </div>
                  </div>
                </td>
                <td>{e.code}</td>
                <td className="num">{e.deviceUserId ?? "—"}</td>
                <td>
                  {e.department ?? <span className="muted">—</span>}
                  {e.designation && <div className="muted small">{e.designation}</div>}
                </td>
                <td>
                  <Enrollment e={e} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list && list.length > 0 && (
        <p className="muted small" style={{ marginTop: "0.5rem" }}>
          {list.length === 1 ? t("{n} employee", { n: list.length }) : t("{n} employees", { n: list.length })}
        </p>
      )}
    </>
  );
}
