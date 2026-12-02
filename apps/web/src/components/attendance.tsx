import { useCallback, useEffect, useRef, useState } from "react";
import { NavLink } from "react-router-dom";
import { api, type AttendanceDay, type Correction, type Org } from "../api";
import { DAY_STATUS, timeAgo } from "../format";
import { useT } from "../i18n";
import { useLive } from "../live";

/** The day's status, with the problems worth a second look written out next to it. */
export function DayBadge({ day }: { day: AttendanceDay }) {
  const t = useT();
  const status = DAY_STATUS[day.status] ?? { label: day.status, tone: "quiet" as const };
  const label = day.status === "holiday" && day.holidayName ? day.holidayName : day.status === "leave" && day.leave ? day.leave.name : t(status.label);
  const flags: { text: string; tone: string }[] = [];
  if (day.stillIn) flags.push({ text: t("In now"), tone: "good" });
  if (day.missedPunch) flags.push({ text: t(day.in ? "No out punch" : "No in punch"), tone: "warn" });
  if (day.earlyLeave) flags.push({ text: t("Left early"), tone: "warn" });
  if (day.manual) flags.push({ text: t("Hand-added punch"), tone: "info" });
  if (day.leave && day.status !== "leave") flags.push({ text: day.leave.half ? t("½ day {code} ({half})", { code: day.leave.code, half: t(day.leave.half === "first" ? "morning" : "afternoon") }) : t("{code}, but punched", { code: day.leave.code }), tone: "info" });
  return (
    <span className="day-badge">
      <span className={`tone ${status.tone}`}>{label}</span>
      {flags.map((f) => (
        <span key={f.text} className={`flag ${f.tone}`}>
          {f.text}
        </span>
      ))}
    </span>
  );
}

/** Branch and department pickers shared by the attendance pages. */
export function ScopeFilters({
  org,
  branchId,
  departmentId,
  onChange,
}: {
  org: Org | null;
  branchId: string;
  departmentId: string;
  onChange: (next: { branchId?: string; departmentId?: string }) => void;
}) {
  const t = useT();
  if (!org) return null;
  return (
    <>
      {org.branches.length > 0 && (
        <div className="field">
          <label htmlFor="f-branch">{t("Branch")}</label>
          <select id="f-branch" value={branchId} onChange={(e) => onChange({ branchId: e.target.value })}>
            <option value="">{t("All branches")}</option>
            {org.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {org.departments.length > 0 && (
        <div className="field">
          <label htmlFor="f-dept">{t("Department")}</label>
          <select id="f-dept" value={departmentId} onChange={(e) => onChange({ departmentId: e.target.value })}>
            <option value="">{t("All departments")}</option>
            {org.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </div>
      )}
    </>
  );
}

export function SubNav({ links, label }: { links: { to: string; text: string; count?: number; end?: boolean }[]; label: string }) {
  return (
    <nav className="subnav no-print" aria-label={label}>
      {links.map((l) => (
        <NavLink key={l.to} to={l.to} end={l.end}>
          {l.text}
          {!!l.count && <span className="count">{l.count}</span>}
        </NavLink>
      ))}
    </nav>
  );
}

export function AttendanceNav() {
  const t = useT();
  const pending = usePendingCorrections();
  return (
    <SubNav
      label={t("Attendance")}
      links={[
        { to: "/attendance", text: t("Daily"), end: true },
        { to: "/attendance/month", text: t("Monthly") },
        { to: "/attendance/corrections", text: t("Corrections"), count: pending },
      ]}
    />
  );
}

export function SchedulesNav() {
  const t = useT();
  return (
    <SubNav
      label={t("Schedules")}
      links={[
        { to: "/schedules", text: t("Shifts"), end: true },
        { to: "/schedules/roster", text: t("Roster") },
        { to: "/schedules/holidays", text: t("Holidays") },
      ]}
    />
  );
}

/** How many hand-added punches wait for approval. */
export function usePendingCorrections(): number {
  const [count, setCount] = useState(0);
  const load = useCallback(() => {
    api<Correction[]>("/api/corrections?status=pending")
      .then((list) => setCount(list.length))
      .catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    window.addEventListener("corrections-changed", load);
    return () => window.removeEventListener("corrections-changed", load);
  }, [load]);
  return count;
}

export const correctionsChanged = () => window.dispatchEvent(new Event("corrections-changed"));

/** timeAgo() in the chosen language: "5 min ago", "just now", or the date. */
export function useTimeAgo() {
  const t = useT();
  return useCallback(
    (iso: string | null, now?: number) => {
      const text = timeAgo(iso, now);
      const m = /^(\d+) (min|h) ago$/.exec(text);
      return m ? t(m[2] === "min" ? "{n} min ago" : "{n} h ago", { n: m[1]! }) : t(text);
    },
    [t],
  );
}

/** Reload when new punches arrive, at most once every few seconds. */
export function useReloadOnPunch(reload: () => void, active = true) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLive(
    (e) => {
      if (!active || e.type !== "punch" || timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        reload();
      }, 3000);
    },
    [reload, active],
  );
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
}
