import { useState, type FormEvent } from "react";
import { api } from "../api";
import { useAuth } from "../auth";
import { useT } from "../i18n";
import { ErrorNotice } from "./common";
import { PunchAlertsSetting } from "./PunchAlerts";

/** Change the email I sign in with (asks for my password). */
export function EmailForm() {
  const t = useT();
  const { me, refresh } = useAuth();
  const [email, setEmail] = useState(me.email ?? "");
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(false);
    try {
      await api("/api/auth/email", { method: "POST", body: { email, password } });
      setPassword("");
      setDone(true);
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  const unchanged = email.trim().toLowerCase() === (me.email ?? "");
  return (
    <form className="surface" onSubmit={save} style={{ marginBottom: "1rem" }}>
      <h2 className="legend">{t("Email")}</h2>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="em-email">{t("Email you sign in with")}</label>
          <input id="em-email" type="email" autoComplete="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="em-password">{t("Your password")}</label>
          <input id="em-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          <span className="hint">{t("Needed to change your email.")}</span>
        </div>
      </div>
      <div className="form-actions">
        <button className="primary" type="submit" disabled={unchanged}>
          {t("Change email")}
        </button>
        {done && (
          <span className="muted small" role="status">
            {t("Changed. Sign in with the new email from now on.")}
          </span>
        )}
      </div>
      <ErrorNotice message={error} />
    </form>
  );
}

/** Change my password. */
export function PasswordForm() {
  const t = useT();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(false);
    try {
      await api("/api/auth/password", { method: "POST", body: { current, next } });
      setCurrent("");
      setNext("");
      setDone(true);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <form className="surface" onSubmit={save}>
      <h2 className="legend">{t("Password")}</h2>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="pw-current">{t("Current password")}</label>
          <input id="pw-current" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="pw-next">{t("New password")}</label>
          <input id="pw-next" type="password" autoComplete="new-password" minLength={10} required value={next} onChange={(e) => setNext(e.target.value)} />
          <span className="hint">{t("At least 10 characters.")}</span>
        </div>
      </div>
      <div className="form-actions">
        <button className="primary" type="submit">
          {t("Change password")}
        </button>
        {done && (
          <span className="muted small" role="status">
            {t("Changed. Other browsers were signed out.")}
          </span>
        )}
      </div>
      <ErrorNotice message={error} />
    </form>
  );
}

/** Turn two-step sign-in on (scan a QR code, confirm a code) or off (with the password). */
export function TwoFactorSection() {
  const t = useT();
  const { me, refresh } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setError(null);
    try {
      setSetup(await api<{ secret: string; qr: string }>("/api/auth/2fa/setup", { method: "POST", body: {} }));
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function enable(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api("/api/auth/2fa/enable", { method: "POST", body: { code } });
      setSetup(null);
      setCode("");
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function disable(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api("/api/auth/2fa/disable", { method: "POST", body: { password } });
      setPassword("");
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="surface" style={{ marginTop: "1rem" }}>
      <h2 className="legend">{t("Two-step sign-in")}</h2>
      {me.twoFactor ? (
        <>
          <p>
            <span className="tone good">{t("On.")}</span> {t("After your password, OpenTipsoi asks for a code from your authenticator app.")}
          </p>
          <form className="inline-form" onSubmit={disable}>
            <div className="field">
              <label htmlFor="tf-pw">{t("Password, to turn it off")}</label>
              <input id="tf-pw" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <button className="danger" type="submit">
              {t("Turn off")}
            </button>
          </form>
        </>
      ) : setup ? (
        <form onSubmit={enable}>
          <ol className="steps">
            <li>{t("Install an authenticator app on your phone: Google Authenticator, Microsoft Authenticator or 2FAS.")}</li>
            <li>
              {t("In the app, add an account and scan this code.")}
              <div className="qr" dangerouslySetInnerHTML={{ __html: setup.qr }} />
              <span className="muted small">
                {t("Cannot scan? Enter this key instead:")} <code className="secret">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
              </span>
            </li>
            <li>
              <div className="inline-form">
                <div className="field">
                  <label htmlFor="tf-code">{t("Type the six-digit code it shows")}</label>
                  <input id="tf-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required value={code} onChange={(e) => setCode(e.target.value)} />
                </div>
                <button className="primary" type="submit">
                  {t("Turn on")}
                </button>
                <button type="button" className="quiet" onClick={() => setSetup(null)}>
                  {t("Cancel")}
                </button>
              </div>
            </li>
          </ol>
        </form>
      ) : (
        <>
          <p className="muted">
            {me.role === "employee"
              ? t("Optional: ask for a code from your phone after your password.")
              : t("Strongly recommended for accounts that see salaries: after the password, OpenTipsoi also asks for a code from your phone.")}
          </p>
          <button onClick={() => void start()}>{t("Set up two-step sign-in")}</button>
        </>
      )}
      <ErrorNotice message={error} />
    </div>
  );
}

/** Staff: my account page. */
export function AccountPage() {
  const t = useT();
  const { me } = useAuth();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("My account")}</h1>
          <p>
            {me.name}
            {me.email && `, ${me.email}`}
          </p>
        </div>
      </div>
      <EmailForm />
      <PasswordForm />
      <TwoFactorSection />
      <PunchAlertsSetting />
    </>
  );
}
