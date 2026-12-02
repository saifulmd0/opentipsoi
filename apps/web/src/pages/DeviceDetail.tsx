import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type Device, type DeviceUser, type HistoryJob } from "../api";
import { useAuth } from "../auth";
import { DeviceStatus, ErrorNotice, useDevices, useOrg, useTick } from "../components/common";
import { deviceName, formatDate, formatTime, timeAgo } from "../format";
import { useT } from "../i18n";
import { useLive } from "../live";

type Notice = { tone: "good" | "error" | "waiting"; text: string } | null;
type T = ReturnType<typeof useT>;

export function DeviceDetail() {
  const t = useT();
  const serial = useParams().serial!;
  const now = useTick();
  const { devices, error, reload } = useDevices();
  const device = devices?.find((d) => d.serial === serial);
  const { can } = useAuth();
  const manager = can("owner", "admin");
  const [notice, setNotice] = useState<Notice>(null);

  async function setStatus(status: Device["status"]) {
    try {
      await api(`/api/devices/${encodeURIComponent(serial)}`, { method: "PATCH", body: { status } });
      setNotice({
        tone: "good",
        text: status === "approved" ? t("Device approved. It connects on its next attempt, within about 10 seconds.") : t("Device blocked and disconnected."),
      });
      reload();
    } catch (e) {
      setNotice({ tone: "error", text: (e as Error).message });
    }
  }

  if (devices && !device) {
    return (
      <>
        <h1>{t("Device not found")}</h1>
        <p className="muted" style={{ marginTop: "0.5rem" }}>
          {t("No device with serial {serial} has connected to this server.", { serial })} <Link to="/devices">{t("Back to devices")}</Link>
        </p>
      </>
    );
  }
  if (!device) return <ErrorNotice message={error} />;

  return (
    <>
      <p className="small" style={{ marginBottom: "0.75rem" }}>
        <Link to="/devices">{t("Devices")}</Link>
      </p>
      <div className="page-head">
        <div>
          <h1>{deviceName(device)}</h1>
          <p>
            <DeviceStatus device={device} />
          </p>
        </div>
        <div className="form-actions" style={{ marginTop: 0 }}>
          {manager && device.status !== "approved" && (
            <button className="primary" onClick={() => setStatus("approved")}>
              {device.status === "blocked" ? t("Unblock") : t("Approve")}
            </button>
          )}
          {manager && device.status !== "blocked" && (
            <button className="danger" onClick={() => setStatus("blocked")}>
              {t("Block")}
            </button>
          )}
        </div>
      </div>

      {notice && (
        <p className={`notice ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"} style={{ marginBottom: "1.5rem" }}>
          {notice.text}
        </p>
      )}
      {device.status === "pending" && !notice && (
        <p className="notice waiting" style={{ marginBottom: "1.5rem" }}>
          {t("This device is asking to connect from {address}. Approve it only if it is yours. Its serial number is printed on the label on the back.", {
            address: device.lastRemoteAddress ?? t("an unknown address"),
          })}
        </p>
      )}

      <dl className="facts surface">
        <div>
          <dt>{t("Serial number")}</dt>
          <dd>{device.serial}</dd>
        </div>
        <div>
          <dt>{t("Model")}</dt>
          <dd>{device.terminalType ?? t("Unknown")}</dd>
        </div>
        <div>
          <dt>{t("Last heard")}</dt>
          <dd>{timeAgo(device.lastSeenAt, now)}</dd>
        </div>
        <div>
          <dt>{t("Connects from")}</dt>
          <dd>{device.lastRemoteAddress ?? "—"}</dd>
        </div>
      </dl>

      {device.status === "approved" && <UsersSection device={device} onNotice={setNotice} />}
      {device.status === "approved" && manager && <HistorySection device={device} />}
      {manager && <SettingsSection device={device} onSaved={reload} />}
    </>
  );
}

function credentials(u: DeviceUser, t: T): string[] {
  const out: string[] = [];
  if (u.fingers.length) out.push(u.fingers.length === 1 ? t("1 fingerprint") : t("{n} fingerprints", { n: u.fingers.length }));
  if (u.faceEnrolled) out.push(t("Face"));
  if (u.card) out.push(t("Card {card}", { card: u.card }));
  if (u.hasPassword) out.push(t("PIN"));
  return out;
}

interface PersonOnDevice extends DeviceUser {
  employee: { id: number; code: string; nameEn: string; nameBn: string | null; status: "active" | "left" } | null;
}
interface MissingEmployee {
  id: number;
  code: string;
  deviceUserId: string;
  nameEn: string;
  nameBn: string | null;
}
interface PeopleView {
  people: PersonOnDevice[];
  notEmployees: number;
  leftButEnrolled: number;
  missing: MissingEmployee[];
}

function UsersSection({ device, onNotice }: { device: Device; onNotice: (n: Notice) => void }) {
  const t = useT();
  const base = `/api/devices/${encodeURIComponent(device.serial)}`;
  const [view, setView] = useState<PeopleView | null>(null);
  const users = view?.people ?? null;
  const [syncing, setSyncing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);

  const load = useCallback(() => {
    api<PeopleView>(`${base}/people`).then(setView).catch((e: Error) => onNotice({ tone: "error", text: e.message }));
  }, [base, onNotice]);
  useEffect(load, [load]);
  useLive((e) => {
    if (e.type === "users" && e.serial === device.serial) load();
  }, [device.serial, load]);

  async function refresh() {
    setSyncing(true);
    try {
      const list = await api<DeviceUser[]>(`${base}/users/sync`, { method: "POST" });
      load();
      onNotice({ tone: "good", text: list.length === 1 ? t("Read 1 person from the device.") : t("Read {n} people from the device.", { n: list.length }) });
    } catch (e) {
      onNotice({ tone: "error", text: (e as Error).message });
    } finally {
      setSyncing(false);
    }
  }

  async function importAll() {
    try {
      const { created } = await api<{ created: number }>("/api/employees/import", { method: "POST", body: { serial: device.serial } });
      onNotice({
        tone: "good",
        text:
          created === 1
            ? t("Created 1 employee from this device. Add their departments on the Employees page.")
            : t("Created {n} employees from this device. Add their departments on the Employees page.", { n: created }),
      });
      load();
    } catch (e) {
      onNotice({ tone: "error", text: (e as Error).message });
    }
  }

  async function addMissing() {
    if (!view) return;
    let added = 0;
    const failures: string[] = [];
    for (const m of view.missing) {
      try {
        const { results } = await api<{ results: { ok: boolean; error?: string }[] }>(`/api/employees/${m.id}/push`, { method: "POST", body: { serials: [device.serial] } });
        if (results[0]?.ok) added++;
        else failures.push(`${m.nameEn}: ${results[0]?.error ?? t("failed")}`);
      } catch (e) {
        failures.push(`${m.nameEn}: ${(e as Error).message}`);
      }
    }
    onNotice(
      failures.length
        ? { tone: "error", text: `${t("Added {n}.", { n: added })} ${failures.join(" ")}` }
        : { tone: "good", text: added === 1 ? t("Added 1 employee to the device.") : t("Added {n} employees to the device.", { n: added }) },
    );
    load();
  }

  async function remove(u: DeviceUser) {
    setConfirmRemove(null);
    try {
      await api(`${base}/users/${u.userId}`, { method: "DELETE" });
      onNotice({ tone: "good", text: t("Removed {name} from the device.", { name: u.name || t("ID {id}", { id: u.userId }) }) });
      load();
    } catch (e) {
      onNotice({ tone: "error", text: (e as Error).message });
    }
  }

  async function enroll(u: DeviceUser, kind: "finger" | "face" | "card") {
    setOpenMenu(null);
    const freeFinger = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].find((n) => !u.fingers.includes(n));
    const what = kind === "finger" ? t("place a finger on the sensor") : kind === "face" ? t("look at the camera") : t("tap their card");
    onNotice({ tone: "waiting", text: t("Starting enrollment for {name}…", { name: u.name || t("ID {id}", { id: u.userId }) }) });
    try {
      const { resultCode } = await api<{ resultCode: string }>(`${base}/users/${u.userId}/enroll`, {
        method: "POST",
        body: kind === "finger" ? { kind, fingerNo: freeFinger } : { kind },
      });
      onNotice(
        resultCode === "Success"
          ? { tone: "waiting", text: t("The device is ready. Ask {name} to {action} now, then refresh the list.", { name: u.name || t("ID {id}", { id: u.userId }), action: what }) }
          : { tone: "error", text: t("The device could not start enrollment ({code}).", { code: resultCode }) },
      );
    } catch (e) {
      onNotice({ tone: "error", text: (e as Error).message });
    }
  }

  const lastSync = users?.[0]?.syncedAt;

  return (
    <section className="section">
      <div className="section-head">
        <div>
          <h2>{t("People on this device")}</h2>
          <p className="muted small">
            {lastSync ? t("Read from the device {date} at {time}.", { date: formatDate(lastSync), time: formatTime(lastSync) }) : t("Not read from the device yet.")}
          </p>
        </div>
        <button onClick={refresh} disabled={!device.online || syncing}>
          {syncing ? t("Reading…") : t("Refresh from device")}
        </button>
      </div>

      {view && view.notEmployees > 0 && (
        <p className="notice waiting" style={{ marginBottom: "1rem" }}>
          {view.notEmployees === 1 ? t("1 person on this device is not an employee yet.") : t("{n} people on this device are not an employee yet.", { n: view.notEmployees })}{" "}
          <button className="quiet" onClick={importAll}>
            {t("Import as employees")}
          </button>
        </p>
      )}
      {view && view.leftButEnrolled > 0 && (
        <p className="notice error" style={{ marginBottom: "1rem" }}>
          {view.leftButEnrolled === 1
            ? t("1 person who has left the company is still on this device and can still punch in. Remove them below.")
            : t("{n} people who have left the company are still on this device and can still punch in. Remove them below.", { n: view.leftButEnrolled })}
        </p>
      )}
      {view && view.missing.length > 0 && (
        <p className="notice waiting" style={{ marginBottom: "1rem" }}>
          {view.missing.length === 1 ? t("1 employee of this branch is not on this device:") : t("{n} employees of this branch are not on this device:", { n: view.missing.length })}{" "}
          {view.missing
            .slice(0, 5)
            .map((m) => m.nameEn)
            .join(", ")}
          {view.missing.length > 5 ? "…" : ""}.{" "}
          <button className="quiet" disabled={!device.online} onClick={addMissing}>
            {view.missing.length === 1 ? t("Add them to the device") : t("Add all to the device")}
          </button>
        </p>
      )}

      <AddPerson device={device} existing={users ?? []} onDone={(n) => { onNotice(n); load(); }} />

      <div className="table-wrap" style={{ marginTop: "1rem" }}>
        <table>
          <thead>
            <tr>
              <th className="num">{t("ID")}</th>
              <th>{t("Name")}</th>
              <th>{t("Can verify with")}</th>
              <th>{t("Role")}</th>
              <th className="num">
                <span className="visually-hidden">{t("Actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {users?.length === 0 && (
              <tr>
                <td colSpan={5} className="empty">
                  {device.online ? t("No one is enrolled on this device yet.") : t("No saved list yet. It is read when the device comes online.")}
                </td>
              </tr>
            )}
            {users?.map((u) => (
              <tr key={u.userId}>
                <td className="num">{u.userId}</td>
                <td>
                  {u.employee ? (
                    <>
                      <Link to={`/employees/${u.employee.id}`} className="row-link">
                        {u.employee.nameEn}
                      </Link>
                      {u.employee.nameBn && <div className="muted small">{u.employee.nameBn}</div>}
                      {u.employee.status === "left" && <div className="status blocked small">{t("Has left the company")}</div>}
                    </>
                  ) : (
                    <>
                      {u.name || <span className="muted">{t("No name")}</span>}
                      <div className="status pending small">{t("Not an employee")}</div>
                    </>
                  )}
                </td>
                <td>
                  <div className="creds">
                    {credentials(u, t).map((c) => (
                      <span key={c} className="cred">
                        {c}
                      </span>
                    ))}
                    {credentials(u, t).length === 0 && <span className="muted small">{t("Nothing yet")}</span>}
                  </div>
                </td>
                <td>{u.privilege === "User" ? t("Staff") : u.privilege}</td>
                <td className="actions">
                  {confirmRemove === u.userId ? (
                    <>
                      <button className="danger" onClick={() => remove(u)}>
                        {t("Remove from device")}
                      </button>{" "}
                      <button className="quiet" onClick={() => setConfirmRemove(null)}>
                        {t("Keep")}
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="menu">
                        <button className="quiet" disabled={!device.online} aria-expanded={openMenu === u.userId} onClick={() => setOpenMenu(openMenu === u.userId ? null : u.userId)}>
                          {t("Enroll")}
                        </button>
                        {openMenu === u.userId && (
                          <span className="menu-list">
                            <button onClick={() => enroll(u, "finger")}>{t("Add a fingerprint")}</button>
                            <button onClick={() => enroll(u, "face")}>{t("Add face")}</button>
                            <button onClick={() => enroll(u, "card")}>{t("Add a card")}</button>
                          </span>
                        )}
                      </span>{" "}
                      <button className="quiet danger" disabled={!device.online} onClick={() => setConfirmRemove(u.userId)}>
                        {t("Remove")}
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!device.online && <p className="muted small" style={{ marginTop: "0.5rem" }}>{t("The device is offline, so people can't be added, enrolled or removed right now.")}</p>}
    </section>
  );
}

function AddPerson({ device, existing, onDone }: { device: Device; existing: DeviceUser[]; onDone: (n: Notice) => void }) {
  const t = useT();
  const [userId, setUserId] = useState("");
  const [name, setName] = useState("");
  const [card, setCard] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const taken = existing.some((u) => u.userId === userId);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/devices/${encodeURIComponent(device.serial)}/users/${userId}`, {
        method: "PUT",
        // Fingerprints and faces are enrolled at the device afterwards, so allow a person with nothing yet.
        body: { name: name.trim(), card: card || undefined, password: pin || undefined, allowNoCertificate: true },
      });
      onDone({ tone: "good", text: t("Added {name} to the device. Use Enroll to add a fingerprint or face.", { name: name.trim() }) });
      setUserId("");
      setName("");
      setCard("");
      setPin("");
    } catch (err) {
      onDone({ tone: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="surface inline-form" onSubmit={submit} aria-label={t("Add a person")}>
      <div className="field">
        <label htmlFor="new-id">{t("ID")}</label>
        <input id="new-id" inputMode="numeric" pattern="\d{1,8}" maxLength={8} value={userId} onChange={(e) => setUserId(e.target.value.replace(/\D/g, ""))} required />
      </div>
      <div className="field">
        <label htmlFor="new-name">{t("Name")}</label>
        <input id="new-name" maxLength={24} value={name} onChange={(e) => setName(e.target.value)} required />
      </div>
      <div className="field">
        <label htmlFor="new-card">{t("Card number")}</label>
        <input id="new-card" inputMode="numeric" value={card} onChange={(e) => setCard(e.target.value.replace(/\D/g, ""))} placeholder={t("Optional")} />
      </div>
      <div className="field">
        <label htmlFor="new-pin">{t("PIN")}</label>
        <input id="new-pin" inputMode="numeric" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} placeholder={t("Optional")} />
      </div>
      <button className="primary" type="submit" disabled={busy || !device.online || !userId || !name.trim() || taken}>
        {taken ? t("ID in use") : busy ? t("Adding…") : t("Add person")}
      </button>
    </form>
  );
}

function SettingsSection({ device, onSaved }: { device: Device; onSaved: () => void }) {
  const t = useT();
  const { org } = useOrg();
  const [branchId, setBranchId] = useState(device.branchId === null ? "" : String(device.branchId));
  const [name, setName] = useState(device.name ?? "");
  const [offset, setOffset] = useState(String(device.utcOffsetMinutes));
  const [allowedIps, setAllowedIps] = useState(device.allowedIps ?? "");
  const [commPassword, setCommPassword] = useState("");
  const [serialAsToken, setSerialAsToken] = useState(device.allowSerialAsToken);
  const [result, setResult] = useState<Notice>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setResult(null);
    try {
      await api(`/api/devices/${encodeURIComponent(device.serial)}`, {
        method: "PATCH",
        body: {
          name: name.trim() || null,
          branchId: branchId ? Number(branchId) : null,
          utcOffsetMinutes: Number(offset),
          allowedIps: allowedIps.trim() || null,
          allowSerialAsToken: serialAsToken,
          ...(commPassword ? { commPassword } : {}),
        },
      });
      setCommPassword("");
      setResult({ tone: "good", text: t("Settings saved.") });
      onSaved();
    } catch (err) {
      setResult({ tone: "error", text: (err as Error).message });
    }
  }

  return (
    <section className="section">
      <h2>{t("Settings")}</h2>
      <form className="surface" onSubmit={save}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="s-name">{t("Name")}</label>
            <input id="s-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder={t("e.g. Front door")} />
          </div>
          <div className="field">
            <label htmlFor="s-branch">{t("Branch")}</label>
            <select id="s-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">{t("No branch")}</option>
              {org?.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <span className="hint">{t("Employees of this branch are expected on this device.")}</span>
          </div>
          <div className="field">
            <label htmlFor="s-clock">{t("Device clock")}</label>
            <select id="s-clock" value={offset} onChange={(e) => setOffset(e.target.value)}>
              <option value="360">{t("Bangladesh time (UTC+6)")}</option>
              <option value="0">UTC</option>
            </select>
            <span className="hint">{t("The time zone the device's clock is set to.")}</span>
          </div>
          <div className="field">
            <label htmlFor="s-ips">{t("Only accept connections from")}</label>
            <input id="s-ips" value={allowedIps} onChange={(e) => setAllowedIps(e.target.value)} placeholder={t("Any address")} />
            <span className="hint">{t("The office's public IP, e.g. 203.0.113.10. Separate several with commas.")}</span>
          </div>
          <div className="field">
            <label htmlFor="s-pass">{t("Communication password")}</label>
            <input id="s-pass" type="password" autoComplete="new-password" value={commPassword} onChange={(e) => setCommPassword(e.target.value)} placeholder={device.hasCommPassword ? t("Set (leave blank to keep)") : t("Not set")} />
            <span className="hint">{t("The password entered in the device's network menu, if any.")}</span>
          </div>
        </div>
        <label className="check" style={{ marginTop: "1rem" }}>
          <input type="checkbox" checked={serialAsToken} onChange={(e) => setSerialAsToken(e.target.checked)} />
          <span>
            {t("Let this device log in with its serial number")}
            <span className="hint muted small" style={{ display: "block" }}>
              {t("Only turn this on if the device fails to connect without it. Anyone who knows the serial could then pose as this device.")}
            </span>
          </span>
        </label>
        <div className="form-actions">
          <button className="primary" type="submit">
            {t("Save settings")}
          </button>
          {result && (
            <span className={result.tone === "error" ? "notice error small" : "muted small"} role="status">
              {result.text}
            </span>
          )}
        </div>
      </form>
    </section>
  );
}

/** Read the punches the device has stored (before it was connected, or while the server was down). */
function HistorySection({ device }: { device: Device }) {
  const t = useT();
  const [job, setJob] = useState<HistoryJob | null>(null);
  const [from, setFrom] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api<{ job: HistoryJob | null }>(`/api/devices/${device.serial}/history`)
      .then((r) => setJob(r.job))
      .catch(() => undefined);
  }, [device.serial]);
  useEffect(load, [load]);
  useLive(
    (e) => {
      if (e.type === "history" && e.job.serial === device.serial) setJob(e.job);
    },
    [device.serial],
  );

  async function start(body: { from?: string | null; resume?: boolean }) {
    setError(null);
    try {
      setJob((await api<{ job: HistoryJob }>(`/api/devices/${device.serial}/history`, { method: "POST", body })).job);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const running = job?.state === "running";
  const total = job?.deviceLogCount ?? null;
  const pct = running && total ? Math.min(100, Math.round((job.read / Math.max(1, total)) * 100)) : null;
  const minutesLeft = running && total ? Math.ceil(((total - job.read) * 0.35) / 60) : null;

  return (
    <section className="section">
      <div className="section-head">
        <h2>{t("Punches stored on the device")}</h2>
      </div>
      <div className="surface">
        <p className="muted">
          {t(
            "The device keeps every punch in its memory. Read them in to fill in days from before this device was connected, or when the server was off. Punches already here are not added twice.",
          )}
        </p>
        {job && (
          <div className="history-job" role="status">
            {running ? (
              <>
                <div className="progress" aria-hidden="true">
                  <span style={{ width: `${pct ?? 5}%` }} />
                </div>
                <p>
                  {total !== null
                    ? t("Reading {read} of {total} punches… {saved} new so far.", { read: job.read.toLocaleString(), total: total.toLocaleString(), saved: job.saved.toLocaleString() })
                    : t("Reading {read} punches… {saved} new so far.", { read: job.read.toLocaleString(), saved: job.saved.toLocaleString() })}
                  {minutesLeft !== null && minutesLeft > 0 && ` ${minutesLeft === 1 ? t("About 1 minute left.") : t("About {n} minutes left.", { n: minutesLeft })}`}
                </p>
              </>
            ) : (
              <p>
                {job.state === "done" ? <span className="tone good">{t("Finished")}</span> : job.state === "stopped" ? <span className="tone warn">{t("Stopped")}</span> : <span className="tone bad">{t("Stopped early")}</span>}{" "}
                {timeAgo(job.finishedAt)}:{" "}
                {job.duplicates
                  ? t("read {read}, added {saved} new, {duplicates} were already here.", { read: job.read.toLocaleString(), saved: job.saved.toLocaleString(), duplicates: job.duplicates.toLocaleString() })
                  : t("read {read}, added {saved} new.", { read: job.read.toLocaleString(), saved: job.saved.toLocaleString() })}
                {job.firstTime && job.lastTime && ` ${t("Punches from {from} to {to}.", { from: formatDate(job.firstTime), to: formatDate(job.lastTime) })}`}
                {job.error && <span className="bad-text"> {job.error}</span>}
                {job.saved > 0 && (
                  <span className="muted small">
                    {" "}
                    {t(
                      "Attendance, payroll and earned leave now include these days. If you add opening leave balances from your old system, leave out earned leave for the same period, or it counts twice.",
                    )}
                  </span>
                )}
              </p>
            )}
          </div>
        )}
        <div className="form-actions">
          {running ? (
            <button onClick={() => void api(`/api/devices/${device.serial}/history/stop`, { method: "POST", body: {} }).catch(() => undefined)}>{t("Stop")}</button>
          ) : (
            <>
              <button className="primary" disabled={!device.online} onClick={() => void start({ from: from || null })}>
                {from ? t("Read punches from {date}", { date: from }) : t("Read all stored punches")}
              </button>
              <div className="field inline-field">
                <label htmlFor="h-from">{t("From (optional)")}</label>
                <input id="h-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
              {(job?.state === "stopped" || job?.state === "failed") && job.lastLogId !== null && (
                <button disabled={!device.online} onClick={() => void start({ resume: true })}>
                  {t("Continue where it stopped")}
                </button>
              )}
            </>
          )}
        </div>
        {!device.online && <p className="muted small">{t("The device must be online.")}</p>}
        <ErrorNotice message={error} />
      </div>
    </section>
  );
}
