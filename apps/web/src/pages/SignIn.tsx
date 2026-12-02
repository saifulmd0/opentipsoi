import { useState, type FormEvent, type ReactNode } from "react";
import { api, type AuthStatus } from "../api";
import { LangSwitch, useT } from "../i18n";

function Shell({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  const t = useT();
  return (
    <div className="signin">
      <aside className="signin-brand" aria-hidden="true">
        <div className="wordmark">
          <img src="/favicon.svg" alt="" width="36" height="36" />
          OpenTipsoi
        </div>
        <p className="signin-pitch">{t("Attendance, leave and pay, straight from your Tipsoi devices.")}</p>
        <ul className="signin-points">
          <li>{t("Every punch counted the moment it happens")}</li>
          <li>{t("Leave and payslips on every employee's phone")}</li>
          <li>{t("Runs on your own computer: your data stays yours")}</li>
        </ul>
      </aside>
      <div className="signin-box">
        <div className="signin-top">
          <div className="wordmark">
            <img src="/favicon.svg" alt="" width="36" height="36" />
            OpenTipsoi
          </div>
          <LangSwitch />
        </div>
        <h1 className="signin-title">{title}</h1>
        {intro && <p className="muted">{intro}</p>}
        {children}
      </div>
    </div>
  );
}

function useSubmit(run: () => Promise<void>) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, submit };
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p className="notice error" role="alert">
      {error}
    </p>
  ) : null;
}

export function SignIn({ status, onDone }: { status: AuthStatus; onDone: () => Promise<void> }) {
  const t = useT();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [ticket, setTicket] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const { error, busy, submit } = useSubmit(async () => {
    if (ticket) {
      try {
        await api("/api/auth/login/code", { method: "POST", body: { ticket, code } });
      } catch (err) {
        if ((err as { code?: string }).code === "ticket_expired") {
          setTicket(null);
          setCode("");
        }
        throw err;
      }
      await onDone();
      return;
    }
    const res = await api<{ twoFactor?: boolean; ticket?: string }>("/api/auth/login", { method: "POST", body: { email, password } });
    if (res.twoFactor && res.ticket) {
      setTicket(res.ticket);
      setPassword("");
      return;
    }
    await onDone();
  });
  if (ticket) {
    return (
      <Shell title={t("Enter your code")} intro={t("Open your authenticator app and type the six-digit code for OpenTipsoi.")}>
        <form onSubmit={submit} className="stack">
          <div className="field">
            <label htmlFor="code">{t("Code")}</label>
            <input
              id="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,7}"
              maxLength={7}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
              autoFocus
            />
          </div>
          <ErrorLine error={error} />
          <button className="primary" type="submit" disabled={busy}>
            {busy ? t("Checking…") : t("Sign in")}
          </button>
          <button type="button" className="quiet" onClick={() => setTicket(null)}>
            {t("Back")}
          </button>
          <p className="muted small">{t("Lost your phone? Ask an owner to turn off two-step sign-in for your account.")}</p>
        </form>
      </Shell>
    );
  }
  return (
    <Shell title={t("Sign in to {company}", { company: status.company.name })}>
      <form onSubmit={submit} className="stack">
        <div className="field">
          <label htmlFor="email">{t("Email or employee number")}</label>
          <input id="email" autoComplete="username" autoCapitalize="none" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </div>
        <div className="field">
          <label htmlFor="password">{t("Password")}</label>
          <input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>
        <ErrorLine error={error} />
        <button className="primary" type="submit" disabled={busy}>
          {busy ? t("Signing in…") : t("Sign in")}
        </button>
        <p className="muted small">{t("Forgot your password? Ask HR or an admin to reset it.")}</p>
      </form>
    </Shell>
  );
}

export function Setup({ onDone }: { onDone: () => Promise<void> }) {
  const t = useT();
  const [form, setForm] = useState({ setupKey: "", company: "", name: "", email: "", password: "" });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const { error, busy, submit } = useSubmit(async () => {
    await api("/api/auth/setup", { method: "POST", body: form });
    await onDone();
  });
  return (
    <Shell
      title={t("Set up OpenTipsoi")}
      intro={
        <>
          {t("Create the first account. It becomes the owner, who can add everyone else. The setup key is the")}{" "}
          <code>ADMIN_API_TOKEN</code> {t("value in the server's")} <code>.env</code> {t("file; it proves you run this server.")}
        </>
      }
    >
      <form onSubmit={submit} className="stack">
        <div className="field">
          <label htmlFor="setup-key">{t("Setup key")}</label>
          <input id="setup-key" type="password" autoComplete="off" value={form.setupKey} onChange={set("setupKey")} required autoFocus />
        </div>
        <div className="field">
          <label htmlFor="company">{t("Company name")}</label>
          <input id="company" value={form.company} onChange={set("company")} required maxLength={200} />
        </div>
        <div className="field">
          <label htmlFor="name">{t("Your name")}</label>
          <input id="name" autoComplete="name" value={form.name} onChange={set("name")} required maxLength={100} />
        </div>
        <div className="field">
          <label htmlFor="email">{t("Your email")}</label>
          <input id="email" type="email" autoComplete="username" value={form.email} onChange={set("email")} required />
        </div>
        <div className="field">
          <label htmlFor="password">{t("Choose a password")}</label>
          <input id="password" type="password" autoComplete="new-password" minLength={10} value={form.password} onChange={set("password")} required />
          <span className="hint">{t("At least 10 characters. A few unrelated words work well.")}</span>
        </div>
        <ErrorLine error={error} />
        <button className="primary" type="submit" disabled={busy}>
          {busy ? t("Setting up…") : t("Create owner account")}
        </button>
      </form>
    </Shell>
  );
}

export function ChangePassword({ status, onDone }: { status: AuthStatus; onDone: () => Promise<void> }) {
  const t = useT();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const { error, busy, submit } = useSubmit(async () => {
    await api("/api/auth/password", { method: "POST", body: { current, next } });
    await onDone();
  });
  return (
    <Shell title={t("Choose your own password")} intro={t("Welcome, {name}. Replace the temporary password you were given.", { name: status.user?.name ?? "" })}>
      <form onSubmit={submit} className="stack">
        <div className="field">
          <label htmlFor="current">{t("Temporary password")}</label>
          <input id="current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required autoFocus />
        </div>
        <div className="field">
          <label htmlFor="next">{t("New password")}</label>
          <input id="next" type="password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} required />
          <span className="hint">{t("At least 10 characters.")}</span>
        </div>
        <ErrorLine error={error} />
        <button className="primary" type="submit" disabled={busy}>
          {busy ? t("Saving…") : t("Save password")}
        </button>
        <button type="button" className="quiet" onClick={() => void api("/api/auth/logout", { method: "POST" }).then(onDone)}>
          {t("Sign out")}
        </button>
      </form>
    </Shell>
  );
}

/** The company requires two-step sign-in for staff: set it up before going on. */
export function RequireTwoFactor({ onDone }: { onDone: () => Promise<void> }) {
  const t = useT();
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const start = useSubmit(async () => {
    setSetup(await api<{ secret: string; qr: string }>("/api/auth/2fa/setup", { method: "POST", body: {} }));
  });
  const confirm = useSubmit(async () => {
    await api("/api/auth/2fa/enable", { method: "POST", body: { code } });
    await onDone();
  });
  return (
    <Shell
      title={t("Turn on two-step sign-in")}
      intro={t("Your company asks everyone who manages staff and salaries to sign in with a code from their phone as well as a password.")}
    >
      {!setup ? (
        <form onSubmit={start.submit} className="stack">
          <p className="muted small">{t("Install an authenticator app first: Google Authenticator, Microsoft Authenticator or 2FAS.")}</p>
          <ErrorLine error={start.error} />
          <button className="primary" type="submit" disabled={start.busy}>
            {t("Show the QR code")}
          </button>
          <button type="button" className="quiet" onClick={() => void api("/api/auth/logout", { method: "POST" }).then(onDone)}>
            {t("Sign out")}
          </button>
        </form>
      ) : (
        <form onSubmit={confirm.submit} className="stack">
          <div className="qr" dangerouslySetInnerHTML={{ __html: setup.qr }} />
          <p className="muted small">
            {t("Scan it in the app, or enter this key:")} <code className="secret">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
          </p>
          <div className="field">
            <label htmlFor="tf-code">{t("Six-digit code from the app")}</label>
            <input id="tf-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
          <ErrorLine error={confirm.error} />
          <button className="primary" type="submit" disabled={confirm.busy}>
            {t("Turn on and continue")}
          </button>
        </form>
      )}
    </Shell>
  );
}
