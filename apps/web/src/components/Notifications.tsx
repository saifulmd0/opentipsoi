import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../api";
import { timeAgo } from "../format";
import { useT } from "../i18n";
import { ErrorNotice } from "./common";
import { TimeInput } from "./TimeInput";

interface Settings {
  emailEnabled: boolean;
  smtpHost: string | null;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string | null;
  fromAddress: string | null;
  smsEnabled: boolean;
  smsMethod: "GET" | "POST";
  leaveAlerts: boolean;
  payslipAlerts: boolean;
  digestTime: string | null;
  absentAlertMinutes: number | null;
  deviceOfflineMinutes: number | null;
  hasSmtpPassword: boolean;
  smtpPasswordReadable: boolean;
  hasSmsUrl: boolean;
  smsUrlReadable: boolean;
  smsHost: string | null;
}

interface LogRow {
  id: number;
  at: string;
  channel: "email" | "sms";
  to: string;
  subject: string;
  status: "sent" | "failed";
  error: string | null;
}

/** Email and SMS alerts: where they go out from, and which ones are on. */
export function NotificationsSection() {
  const t = useT();
  const [s, setS] = useState<Settings | null>(null);
  const [password, setPassword] = useState<string | null>(null);
  const [smsUrl, setSmsUrl] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState({ channel: "email" as "email" | "sms", to: "" });
  const [testResult, setTestResult] = useState<string | null>(null);
  const [log, setLog] = useState<LogRow[]>([]);
  const [showLog, setShowLog] = useState(false);

  const load = useCallback(() => {
    api<Settings>("/api/notifications/settings")
      .then(setS)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!s) return;
    setError(null);
    setSaved(null);
    try {
      const body = {
        emailEnabled: s.emailEnabled,
        smtpHost: s.smtpHost || null,
        smtpPort: s.smtpPort,
        smtpSecure: s.smtpSecure,
        smtpUser: s.smtpUser || null,
        fromAddress: s.fromAddress || null,
        smsEnabled: s.smsEnabled,
        smsMethod: s.smsMethod,
        leaveAlerts: s.leaveAlerts,
        payslipAlerts: s.payslipAlerts,
        digestTime: s.digestTime || null,
        absentAlertMinutes: s.absentAlertMinutes,
        deviceOfflineMinutes: s.deviceOfflineMinutes,
        ...(password !== null ? { smtpPassword: password } : {}),
        ...(smsUrl !== null ? { smsUrl } : {}),
      };
      setS(await api<Settings>("/api/notifications/settings", { method: "PATCH", body }));
      setPassword(null);
      setSmsUrl(null);
      setSaved(t("Saved."));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function sendTest(e: FormEvent) {
    e.preventDefault();
    setTestResult(null);
    try {
      await api("/api/notifications/test", { method: "POST", body: test });
      setTestResult(test.channel === "email" ? t("Sent. Check the inbox (and spam folder).") : t("Sent. It can take a minute to arrive."));
    } catch (err) {
      setTestResult((err as Error).message);
    }
  }

  if (!s) return <ErrorNotice message={error} />;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((x) => (x ? { ...x, [k]: v } : x));
  const optionalNumber = (k: "absentAlertMinutes" | "deviceOfflineMinutes") => (e: { target: { value: string } }) => set(k, e.target.value ? Number(e.target.value) : null);

  return (
    <section className="section">
      <h2>{t("Alerts by email and SMS")}</h2>
      <p className="muted small section-hint">{t('Leave requests and decisions, payslips, a daily attendance summary, "not in yet" messages, and devices that go offline.')}</p>
      <form className="surface" onSubmit={save}>
        <h3 className="legend">{t("Which alerts")}</h3>
        <div className="checks">
          <label className="check">
            <input type="checkbox" checked={s.leaveAlerts} onChange={(e) => set("leaveAlerts", e.target.checked)} />
            <span>{t("Leave: tell the line manager or HR about requests, and the employee about the decision")}</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={s.payslipAlerts} onChange={(e) => set("payslipAlerts", e.target.checked)} />
            <span>{t("Payslips: tell employees with a portal account when their payslip is ready")}</span>
          </label>
        </div>
        <div className="form-grid" style={{ marginTop: "0.75rem" }}>
          <div className="field">
            <label htmlFor="n-digest">{t("Daily summary to staff at")}</label>
            <TimeInput id="n-digest" emptyLabel={t("Off")} value={s.digestTime ?? ""} onChange={(v) => set("digestTime", v || null)} />
            <span className="hint">{t("Who is in, late, not in and on leave.")}</span>
          </div>
          <div className="field">
            <label htmlFor="n-absent">{t("Tell employees not in after (minutes)")}</label>
            <input id="n-absent" type="number" min={5} max={600} placeholder={t("Off")} value={s.absentAlertMinutes ?? ""} onChange={optionalNumber("absentAlertMinutes")} />
            <span className="hint">{t("Counted from their shift's start. Needs their phone or email on their profile.")}</span>
          </div>
          <div className="field">
            <label htmlFor="n-offline">{t("Device offline for (minutes)")}</label>
            <input id="n-offline" type="number" min={5} max={1440} placeholder={t("Off")} value={s.deviceOfflineMinutes ?? ""} onChange={optionalNumber("deviceOfflineMinutes")} />
            <span className="hint">{t("Owners and admins get an email.")}</span>
          </div>
        </div>

        <h3 className="legend" style={{ marginTop: "1.5rem" }}>
          {t("Email")}
        </h3>
        <label className="check">
          <input type="checkbox" checked={s.emailEnabled} onChange={(e) => set("emailEnabled", e.target.checked)} />
          <span>{t("Send email")}</span>
        </label>
        {s.emailEnabled && (
          <div className="form-grid" style={{ marginTop: "0.75rem" }}>
            <div className="field">
              <label htmlFor="n-host">{t("Mail server (SMTP)")}</label>
              <input id="n-host" required value={s.smtpHost ?? ""} onChange={(e) => set("smtpHost", e.target.value)} placeholder={t("e.g. smtp.gmail.com")} />
            </div>
            <div className="field">
              <label htmlFor="n-port">{t("Port")}</label>
              <input id="n-port" type="number" min={1} max={65535} value={s.smtpPort} onChange={(e) => set("smtpPort", Number(e.target.value))} />
              <label className="check" style={{ marginTop: "0.35rem" }}>
                <input type="checkbox" checked={s.smtpSecure} onChange={(e) => set("smtpSecure", e.target.checked)} />
                <span className="small">{t("TLS from the start (port 465)")}</span>
              </label>
            </div>
            <div className="field">
              <label htmlFor="n-user">{t("User name")}</label>
              <input id="n-user" autoComplete="off" value={s.smtpUser ?? ""} onChange={(e) => set("smtpUser", e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="n-pass">{t("Password")}</label>
              <input
                id="n-pass"
                type="password"
                autoComplete="new-password"
                value={password ?? ""}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={s.hasSmtpPassword ? t("Saved. Type to replace") : ""}
              />
              {!s.smtpPasswordReadable && <span className="hint bad-text">{t("The saved password cannot be read (the server's key changed). Enter it again.")}</span>}
              <span className="hint">{t("For Gmail, use an app password.")}</span>
            </div>
            <div className="field">
              <label htmlFor="n-from">{t("Send as")}</label>
              <input id="n-from" required value={s.fromAddress ?? ""} onChange={(e) => set("fromAddress", e.target.value)} placeholder="Company HR <hr@example.com>" />
            </div>
          </div>
        )}

        <h3 className="legend" style={{ marginTop: "1.5rem" }}>
          SMS
        </h3>
        <label className="check">
          <input type="checkbox" checked={s.smsEnabled} onChange={(e) => set("smsEnabled", e.target.checked)} />
          <span>{t("Send SMS through a gateway")}</span>
        </label>
        {s.smsEnabled && (
          <div className="form-grid" style={{ marginTop: "0.75rem" }}>
            <div className="field wide">
              <label htmlFor="n-sms">{t("Gateway link")}</label>
              <input
                id="n-sms"
                type="password"
                autoComplete="off"
                value={smsUrl ?? ""}
                onChange={(e) => setSmsUrl(e.target.value)}
                placeholder={s.hasSmsUrl ? t("Saved ({host}). Paste a new link to replace", { host: String(s.smsHost) }) : "https://gateway.example.com/send?api_key=…&number={to}&message={message}"}
              />
              <span className="hint">
                {t("The link your SMS provider gives you for sending one message, with")} <code>{"{to}"}</code> {t("where the number goes and")} <code>{"{message}"}</code> {t("where the text goes. It is stored encrypted.")}
              </span>
              {!s.smsUrlReadable && <span className="hint bad-text">{t("The saved link cannot be read (the server's key changed). Paste it again.")}</span>}
            </div>
            <div className="field">
              <label htmlFor="n-method">{t("Method")}</label>
              <select id="n-method" value={s.smsMethod} onChange={(e) => set("smsMethod", e.target.value as "GET" | "POST")}>
                <option value="GET">GET</option>
                <option value="POST">POST</option>
              </select>
            </div>
          </div>
        )}
        <div className="form-actions">
          <button className="primary" type="submit">
            {t("Save alert settings")}
          </button>
          {saved && (
            <span className="muted small" role="status">
              {saved}
            </span>
          )}
        </div>
        <ErrorNotice message={error} />
      </form>

      {(s.emailEnabled || s.smsEnabled) && (
        <form className="surface inline-form" onSubmit={sendTest} style={{ marginTop: "0.75rem" }}>
          <div className="field">
            <label htmlFor="n-test-ch">{t("Send a test")}</label>
            <select id="n-test-ch" value={test.channel} onChange={(e) => setTest((x) => ({ ...x, channel: e.target.value as "email" | "sms" }))}>
              {s.emailEnabled && <option value="email">{t("Email")}</option>}
              {s.smsEnabled && <option value="sms">SMS</option>}
            </select>
          </div>
          <div className="field">
            <label htmlFor="n-test-to">{t("Send to")}</label>
            <input id="n-test-to" required value={test.to} onChange={(e) => setTest((x) => ({ ...x, to: e.target.value }))} placeholder={test.channel === "email" ? "you@example.com" : "01711000000"} />
          </div>
          <button type="submit">{t("Send test")}</button>
          {testResult && (
            <span className="small" role="status">
              {testResult}
            </span>
          )}
        </form>
      )}

      <p style={{ marginTop: "0.75rem" }}>
        <button
          className="linkish"
          onClick={() => {
            setShowLog((v) => !v);
            api<LogRow[]>("/api/notifications/log").then(setLog).catch(() => undefined);
          }}
        >
          {showLog ? t("Hide what was sent") : t("Show what was sent")}
        </button>
      </p>
      {showLog && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t("When")}</th>
                <th>{t("Sent to")}</th>
                <th>{t("Message")}</th>
                <th>{t("Result")}</th>
              </tr>
            </thead>
            <tbody>
              {log.length === 0 && (
                <tr>
                  <td colSpan={4} className="empty">
                    {t("Nothing sent yet.")}
                  </td>
                </tr>
              )}
              {log.map((l) => (
                <tr key={l.id}>
                  <td className="small nowrap">{timeAgo(l.at)}</td>
                  <td className="small">
                    {l.channel === "sms" ? "SMS " : ""}
                    {l.to}
                  </td>
                  <td className="small">{l.subject}</td>
                  <td className="small">{l.status === "sent" ? <span className="tone good">{t("Sent")}</span> : <span className="bad-text">{l.error ?? t("Failed")}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
