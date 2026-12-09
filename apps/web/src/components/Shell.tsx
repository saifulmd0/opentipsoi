import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api";
import { NavLink, useLocation } from "react-router-dom";
import { useAuth } from "../auth";
import { LangSwitch, useT } from "../i18n";
import { InstallApp } from "../install";
import { useLiveStatus } from "../live";
import { usePendingLeave } from "../pages/Leave";
import { usePayrollAccess } from "../pages/Payroll";
import { usePendingCorrections } from "./attendance";

/** 20px line icons, drawn with the current text colour. */
const paths: Record<string, ReactNode> = {
  today: (
    <>
      <path d="M4 11.5 12 4l8 7.5" />
      <path d="M6 10v9.5h12V10" />
      <path d="M10 19.5v-5h4v5" />
    </>
  ),
  attendance: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="2" />
      <path d="M3.5 9.5h17M8 3v4M16 3v4" />
      <path d="m8.5 14.5 2.2 2.2 4.8-4.7" />
    </>
  ),
  leave: (
    <>
      <path d="M12 3a8 8 0 0 1 8 8H4a8 8 0 0 1 8-8Z" />
      <path d="M12 11v8.5a1.5 1.5 0 0 1-3 0" />
    </>
  ),
  schedules: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  punches: (
    <>
      <path d="M7.5 18.5a8.5 8.5 0 0 1-1-4c0-3.6 2.5-6.5 5.5-6.5s5.5 2.9 5.5 6.5" />
      <path d="M10 19.5c-.6-1.3-1-2.9-1-4.7 0-1.9 1.3-3.3 3-3.3s3 1.4 3 3.3c0 1-.1 2-.4 2.9" />
      <path d="M12 14.5c0 2 .4 3.6 1.2 5" />
      <path d="M4.5 9.5A8.8 8.8 0 0 1 12 5a8.8 8.8 0 0 1 7.5 4.5" />
    </>
  ),
  employees: (
    <>
      <circle cx="9" cy="8.5" r="3.2" />
      <path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" />
      <path d="M15.5 5.6a3.2 3.2 0 0 1 0 5.8M17 14.3c1.9.6 3.1 2.2 3.5 4.7" />
    </>
  ),
  payroll: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="2" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M6.5 9.5v5M17.5 9.5v5" />
    </>
  ),
  devices: (
    <>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
      <rect x="8.5" y="5.5" width="7" height="6" rx="0.8" />
      <circle cx="12" cy="17" r="1.6" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8" />
    </>
  ),
  integrations: (
    <>
      <path d="M9 3.5v4M15 3.5v4" />
      <path d="M6.5 7.5h11v3a5.5 5.5 0 0 1-11 0v-3Z" />
      <path d="M12 16v4.5" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  guide: (
    <>
      <path d="M4 5.5C6.5 4.3 9.3 4.3 12 6c2.7-1.7 5.5-1.7 8-.5V19c-2.5-1.2-5.3-1.2-8 .5-2.7-1.7-5.5-1.7-8-.5Z" />
      <path d="M12 6v13.5" />
    </>
  ),
  account: (
    <>
      <circle cx="12" cy="9" r="3.5" />
      <path d="M5 20c.9-3.6 3.6-5.5 7-5.5s6.1 1.9 7 5.5" />
    </>
  ),
  payslip: (
    <>
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2Z" />
      <path d="M9 8h6M9 12h6M9 16h3" />
    </>
  ),
  team: (
    <>
      <circle cx="12" cy="8" r="3" />
      <circle cx="5.5" cy="10.5" r="2.2" />
      <circle cx="18.5" cy="10.5" r="2.2" />
      <path d="M7.5 19.5c.5-3 2.3-4.7 4.5-4.7s4 1.7 4.5 4.7M2.5 18c.3-1.9 1.4-3 3-3.3M21.5 18c-.3-1.9-1.4-3-3-3.3" />
    </>
  ),
};

export function Icon({ name, size = 20 }: { name: keyof typeof paths | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

/** The running version, and for owners the newest one available to install, checked once an hour. */
function useVersion(owner: boolean): { current: string | null; update: string | null } {
  const [v, setV] = useState<{ current: string | null; update: string | null }>({ current: null, update: null });
  useEffect(() => {
    const load = () =>
      void api<{ version: string; updateAvailable: string | null }>("/api/version")
        .then((r) => setV({ current: r.version, update: r.updateAvailable }))
        .catch(() => undefined);
    load();
    if (!owner) return;
    const id = setInterval(load, 3600_000);
    return () => clearInterval(id);
  }, [owner]);
  return v;
}

const ROLE_LABEL = { owner: "Owner", admin: "Admin", hr: "HR", employee: "Employee" } as const;

/** The staff app: a sidebar of grouped sections, a menu on phones. */
export function StaffShell({ children }: { children: ReactNode }) {
  const t = useT();
  const live = useLiveStatus();
  const { me, signOut, can, status } = useAuth();
  const payroll = usePayrollAccess();
  const leave = usePendingLeave();
  const corrections = usePendingCorrections();
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const { current: version, update } = useVersion(me.role === "owner");
  useEffect(() => setOpen(false), [pathname]);

  const link = (to: string, icon: string, label: string, count?: number, end?: boolean) => (
    <NavLink to={to} end={end}>
      <Icon name={icon} />
      {t(label)}
      {!!count && <span className="count">{count}</span>}
    </NavLink>
  );

  return (
    <div className="app">
      <div className="mobile-bar no-print">
        <NavLink to="/" className="wordmark">
          <img src="/favicon.svg" alt="" width="28" height="28" />
          OpenTipsoi
        </NavLink>
        <button onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="sidebar">
          <Icon name="menu" />
          {t("Menu")}
        </button>
      </div>
      <aside id="sidebar" className={`sidebar no-print${open ? " open" : ""}`}>
        <NavLink to="/" className="wordmark" title={status.company.name}>
          <img src="/favicon.svg" alt="" width="34" height="34" />
          <span>
            OpenTipsoi
            <span className="company">{status.company.name}</span>
          </span>
        </NavLink>
        <nav className="side-nav" aria-label={t("Main")}>
          <div className="side-group">{link("/", "today", "Today", undefined, true)}</div>
          <div className="side-group">
            <span className="side-label">{t("Time")}</span>
            {link("/attendance", "attendance", "Attendance", can("owner", "admin") ? corrections : 0)}
            {link("/leave", "leave", "Leave", leave)}
            {link("/schedules", "schedules", "Schedules")}
            {link("/punches", "punches", "Punches")}
          </div>
          <div className="side-group">
            <span className="side-label">{t("People")}</span>
            {link("/employees", "employees", "Employees")}
            {payroll && link("/payroll", "payroll", "Payroll")}
          </div>
          <div className="side-group">
            <span className="side-label">{t("Setup")}</span>
            {link("/devices", "devices", "Devices")}
            {can("owner", "admin") && link("/settings", "settings", "Settings", update ? 1 : 0)}
            {can("owner", "admin") && link("/integrations", "integrations", "Integrations")}
            {link("/help", "guide", "Guide")}
          </div>
        </nav>
        <div className="side-foot">
          <NavLink to="/account" className="who" title={me.email ?? undefined}>
            {me.name}
          </NavLink>
          <span className="role">{t(ROLE_LABEL[me.role])}</span>
          <span className={live ? "status online" : "status pending"} title={live ? t("New punches appear without reloading") : t("Trying to reconnect to the server")}>
            {live ? t("Live") : t("Reconnecting")}
          </span>
          <div className="side-actions">
            <button className="quiet" onClick={() => void signOut()}>
              {t("Sign out")}
            </button>
            <LangSwitch />
          </div>
          <InstallApp className="side-install" />
          {version && (
            <span className="side-version">
              {t("Version {version}", { version })} ·{" "}
              <a href="https://github.com/saifulmd0/opentipsoi/blob/main/docs/CHANGELOG.md" target="_blank" rel="noreferrer">
                {t("What's new")}
              </a>
            </span>
          )}
        </div>
      </aside>
      <main>{children}</main>
    </div>
  );
}
