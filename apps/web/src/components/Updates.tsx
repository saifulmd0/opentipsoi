import { useCallback, useEffect, useRef, useState } from "react";
import { api, type UpdateStatus } from "../api";
import { formatDate, formatTime, timeAgo } from "../format";
import { useT } from "../i18n";
import { useLive } from "../live";
import { ErrorNotice } from "./common";

const STEPS = ["Downloading", "Checking the signature", "Unpacking", "Backing up the database", "Restarting"];

function size(bytes: number) {
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Settings → Updates (owners): the running version, new versions, automatic installs and backups. */
export function UpdatesSection() {
  const t = useT();
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState<string | null>(null);
  const loadedVersion = useRef<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [pendingKeep, setPendingKeep] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await api<UpdateStatus>("/api/updates");
      loadedVersion.current ??= s.currentVersion;
      setStatus(s);
      return s;
    } catch (err) {
      setError((err as Error).message);
      return null;
    }
  }, []);
  useEffect(() => void load(), [load]);

  useLive(
    (e) => {
      if (e.type !== "update") return;
      setStatus((s) => (s ? { ...s, job: e.job } : s));
      if (e.job.state === "restarting") setWaiting(e.job.version);
    },
    [],
  );

  // While the server restarts into the new version, ask until it answers with it, then reload
  // the page so the new web interface is used too.
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => {
      void api<{ version: string }>("/api/version")
        .then((v) => {
          if (v.version === waiting) window.location.reload();
        })
        .catch(() => undefined);
    }, 3000);
    const giveUp = setTimeout(() => {
      setWaiting(null);
      void load();
    }, 180_000);
    return () => {
      clearInterval(id);
      clearTimeout(giveUp);
    };
  }, [waiting, load]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!status) {
    return (
      <section className="section">
        <h2>{t("Updates")}</h2>
        <ErrorNotice message={error} />
      </section>
    );
  }

  const job = status.job;
  const installing = !!job && job.state !== "failed";
  const next = status.available[0];
  const stepIndex = job ? STEPS.indexOf(job.step) : -1;

  return (
    <section className="section" id="updates">
      <h2>{t("Updates")}</h2>
      <div className="surface">
        <div className="inline-row" style={{ justifyContent: "space-between" }}>
          <div>
            <div className="update-version">OpenTipsoi {status.currentVersion}</div>
            <div className="muted small">
              {status.checkedAt ? t("Checked {when}", { when: timeAgo(status.checkedAt) }) : t("Not checked yet")}
              {status.imageVersion && status.imageVersion !== status.currentVersion && <> · {t("container image {v}", { v: status.imageVersion })}</>}
            </div>
          </div>
          <button disabled={busy || installing} onClick={() => void run(async () => setStatus(await api<UpdateStatus>("/api/updates/check", { method: "POST" })))}>
            {t("Check for updates")}
          </button>
        </div>

        {status.checkError && <p className="notice waiting">{status.checkError}</p>}
        {status.failedVersions.length > 0 && (
          <p className="notice waiting">{t("Version {v} could not start, so OpenTipsoi went back to the version before. It will not be installed again.", { v: status.failedVersions.join(", ") })}</p>
        )}

        {installing && job ? (
          <div className="history-job" role="status">
            <div className="progress" aria-hidden="true">
              <span style={{ width: `${Math.max(8, ((stepIndex + 1) / STEPS.length) * 100)}%` }} />
            </div>
            <strong>{t("Installing {v}", { v: job.version })}</strong> · {t(job.step)}…
            {job.state === "restarting" && <div className="muted small">{t("The page reloads when the new version is running. Devices reconnect by themselves.")}</div>}
          </div>
        ) : next ? (
          <div className="update-card">
            <div>
              <strong>{t("Version {v} is available", { v: next.version })}</strong>
              {next.publishedAt && <span className="muted small"> · {formatDate(next.publishedAt.slice(0, 10))}</span>}
            </div>
            {next.notes && <pre className="release-notes">{next.notes.replace(/\n[ \t]+/g, " ")}</pre>}
            {status.available.length > 1 && <p className="muted small">{t("Installing it also brings the changes of {n} earlier versions.", { n: status.available.length - 1 })}</p>}
            <p className="small">
              <a href={next.url} target="_blank" rel="noreferrer">
                {t("Full release notes")}
              </a>
            </p>
            {next.needsNewImage ? (
              <p className="notice waiting">{t("This version needs a newer container image ({v} or later). Update the image as described in docs/UPDATING.md.", { v: next.minImageVersion ?? "" })}</p>
            ) : status.canInstall ? (
              <>
                <button className="primary" disabled={busy} onClick={() => void run(() => api("/api/updates/install", { method: "POST", body: { version: next.version } }))}>
                  {t("Install {v} now", { v: next.version })}
                </button>
                <p className="muted small">{t("The database is backed up first. OpenTipsoi restarts, which takes under a minute; devices keep their punches and send them when it is back.")}</p>
              </>
            ) : (
              <p className="notice">{status.cannotInstallReason}</p>
            )}
          </div>
        ) : (
          !status.checkError && status.checkedAt && <p className="notice good">{t("You have the newest version.")}</p>
        )}
        {job?.state === "failed" && <p className="notice error">{t("The update to {v} failed: {error} Nothing was changed.", { v: job.version, error: job.error ?? "" })}</p>}
        <ErrorNotice message={error} />

        {status.canInstall && (
          <div className="update-auto">
            <label className="check">
              <input
                type="checkbox"
                checked={status.settings.autoInstall}
                onChange={(e) => void run(async () => setStatus(await api<UpdateStatus>("/api/updates/settings", { method: "PATCH", body: { autoInstall: e.target.checked } })))}
              />
              <span>{t("Install new versions automatically")}</span>
            </label>
            {status.settings.autoInstall && (
              <label className="inline-field small">
                {t("at")}
                <select
                  value={status.settings.installHour}
                  onChange={(e) => void run(async () => setStatus(await api<UpdateStatus>("/api/updates/settings", { method: "PATCH", body: { installHour: Number(e.target.value) } })))}
                >
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {formatTime(`2000-01-01T${String(h).padStart(2, "0")}:00:00`)}
                    </option>
                  ))}
                </select>
                {t("(company time), when nobody is working")}
              </label>
            )}
          </div>
        )}
      </div>

      {status.canInstall && (
        <>
          <h3 className="legend" style={{ marginTop: "1.25rem" }}>
            {t("Database backups")}
          </h3>
          <p className="muted small">
            {status.nightlyBackups ? t("A backup is made every night and before every update.") : t("A backup is made before every update.")}{" "}
            {t("Download them now and then and keep them somewhere other than this server.")}
          </p>
          <div className="inline-row backup-keep">
            <label className="inline-field small" htmlFor="backup-keep">
              {t("Keep the newest")}
              <select
                id="backup-keep"
                value={pendingKeep ?? status.settings.backupKeep}
                disabled={busy}
                onChange={(e) => {
                  const keep = Number(e.target.value);
                  // Fewer than there are now deletes the oldest at once: ask first.
                  if (keep < status.backups.length) setPendingKeep(keep);
                  else void run(async () => setStatus(await api<UpdateStatus>("/api/updates/settings", { method: "PATCH", body: { backupKeep: keep } })));
                }}
              >
                {[...new Set([3, 5, 7, 10, 14, 21, 30, 60, 90, status.settings.backupKeep])]
                  .sort((a, b) => a - b)
                  .map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
              </select>
              {t("backups")}
            </label>
            {status.backups.length > 0 && (
              <span className="muted small">{t("{n} backups now, {size} in all", { n: status.backups.length, size: size(status.backups.reduce((sum, b) => sum + b.size, 0)) })}</span>
            )}
          </div>
          {pendingKeep !== null && (
            <div className="notice waiting">
              <p>{t("This deletes the {n} oldest backups now. They cannot be brought back.", { n: status.backups.length - pendingKeep })}</p>
              <div className="inline-row">
                <button
                  className="danger"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      setStatus(await api<UpdateStatus>("/api/updates/settings", { method: "PATCH", body: { backupKeep: pendingKeep } }));
                      setPendingKeep(null);
                    })
                  }
                >
                  {t("Keep {n} and delete the rest", { n: pendingKeep })}
                </button>
                <button className="quiet" onClick={() => setPendingKeep(null)}>
                  {t("Cancel")}
                </button>
              </div>
            </div>
          )}
          <p className="muted small">{t("Older backups are deleted after each new one. The newest backup from before an update is always kept, so that update can be undone.")}</p>
          {status.backups.length > 0 && (
            <table className="data">
              <tbody>
                {status.backups.map((b) => (
                  <tr key={b.name}>
                    <td>
                      {formatDate(b.createdAt.slice(0, 10))} {formatTime(b.createdAt)}
                    </td>
                    <td className="muted">{b.name.replace(/^opentipsoi-/, "").replace(/-\d{8}-\d{4}\.dump$/, "")}</td>
                    <td className="num">{size(b.size)}</td>
                    <td className="actions">
                      {confirmDelete === b.name ? (
                        <>
                          <button
                            className="danger"
                            disabled={busy}
                            onClick={() =>
                              void run(async () => {
                                setStatus(await api<UpdateStatus>(`/api/backups/${encodeURIComponent(b.name)}`, { method: "DELETE" }));
                                setConfirmDelete(null);
                              })
                            }
                          >
                            {t("Delete for good")}
                          </button>{" "}
                          <button className="quiet" onClick={() => setConfirmDelete(null)}>
                            {t("Cancel")}
                          </button>
                        </>
                      ) : (
                        <>
                          <a href={`/api/backups/${encodeURIComponent(b.name)}`} download>
                            {t("Download")}
                          </a>{" "}
                          <button className="quiet" onClick={() => setConfirmDelete(b.name)}>
                            {t("Delete")}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <button
            style={{ marginTop: "0.5rem" }}
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api("/api/backups", { method: "POST" });
                await load();
              })
            }
          >
            {t("Back up now")}
          </button>
        </>
      )}
    </section>
  );
}
