import type { Punch } from "../api";
import { attendLabel, formatTime, verifyLabel } from "../format";
import { useT } from "../i18n";

/** The touch keys printed on the P205's glass, row by row, with the letters under each digit. */
const KEYS: [string, string][][] = [
  [["1", ""], ["2", "ABC"], ["3", "DEF"], ["4", "GHI"]],
  [["5", "JKL"], ["6", "MNO"], ["7", "PQRS"], ["8", "TUV"]],
  [["▼", ""], ["9", "WXYZ"], ["0", ""], ["ESC", ""]],
];

/**
 * The live punch feed, drawn as the Tipsoi Prompt P205 it comes from: black glass in a
 * champagne metal frame, the light bar and two cameras on top, the small blue screen,
 * the touch keypad, and the fingerprint sensor with its red light at the bottom.
 * The newest punch sits in the highlighted row, like the device's selected menu item.
 */
export function Terminal({ punches, dateLabel, freshId }: { punches: Punch[]; dateLabel: string; freshId: number | null }) {
  const t = useT();
  return (
    <figure className="terminal" style={{ margin: 0 }} aria-label={t("Live punches")}>
      <div className="p205-light" aria-hidden="true" />
      <div className="p205-cams" aria-hidden="true">
        <i />
        <i />
      </div>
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
      <div className="p205-keys" aria-hidden="true">
        {KEYS.flat().map(([key, letters]) => (
          <span key={key} className={key.length > 1 ? "word" : undefined}>
            {key}
            {letters && <small>{letters}</small>}
          </span>
        ))}
        <span className="word ok">
          OK<small>MENU</small>
        </span>
        <span className="bell">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
            <path d="M12 3.5 4.5 19h15L12 3.5Z" />
            <path d="M10 19a2 2 0 0 0 4 0" />
          </svg>
          <b>F1</b>
        </span>
      </div>
      <div className="p205-foot" aria-hidden="true">
        <span className="p205-brand">টিপসই</span>
        <span className="p205-sensor" />
      </div>
    </figure>
  );
}
