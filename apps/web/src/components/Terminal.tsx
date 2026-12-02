import type { Punch } from "../api";
import { attendLabel, formatTime, verifyLabel } from "../format";
import { useT } from "../i18n";

/**
 * The live punch feed, drawn as the Tipsoi terminal's own screen:
 * newest punch on top in the highlighted row, like the device's selected menu item.
 */
export function Terminal({ punches, dateLabel, freshId }: { punches: Punch[]; dateLabel: string; freshId: number | null }) {
  const t = useT();
  return (
    <figure className="terminal" style={{ margin: 0 }} aria-label={t("Live punches")}>
      <div className="terminal-glare" aria-hidden="true" />
      <div className="lcd">
        <div className="lcd-title">
          {t("Live punches")} <span>{dateLabel}</span>
        </div>
        {punches.length === 0 ? (
          <p className="lcd-empty">{t("No one has punched in yet today. New punches appear here the moment they happen.")}</p>
        ) : (
          <ol aria-live="polite">
            {punches.map((p) => (
              <li key={p.id} className={p.id === freshId ? "fresh" : undefined}>
                <span className="who">{p.userName || `ID ${p.deviceUserId}`}</span>
                <span className="when">{formatTime(p.punchedAt)}</span>
                <span className="how">
                  {t("{status} by {method}", { status: t(attendLabel(p.attendStatus)), method: t(verifyLabel(p.verifyMode)).toLowerCase() })}
                  {p.userName ? `, ID ${p.deviceUserId}` : ""}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
      <div className="terminal-sensor" aria-hidden="true" />
    </figure>
  );
}
