import { useState } from "react";
import { getTimeFormat } from "../format";
import { useT } from "../i18n";

interface Parts {
  h: string;
  m: string;
  p: "" | "AM" | "PM";
}

const pad = (n: number) => String(n).padStart(2, "0");
const HOURS_12 = Array.from({ length: 12 }, (_, i) => String(i + 1));
const HOURS_24 = Array.from({ length: 24 }, (_, i) => pad(i));
const MINUTES = Array.from({ length: 60 }, (_, i) => pad(i));

function parse(value: string, h12: boolean): Parts {
  const m = /^(\d{1,2}):(\d{2})/.exec(value);
  if (!m) return { h: "", m: "", p: "" };
  const hour = Number(m[1]);
  return h12 ? { h: String(hour % 12 || 12), m: m[2]!, p: hour < 12 ? "AM" : "PM" } : { h: pad(hour), m: m[2]!, p: "" };
}

/** "HH:MM" in 24-hour form, or "" until every part is chosen. */
function compose(parts: Parts, h12: boolean): string {
  if (!parts.h || !parts.m || (h12 && !parts.p)) return "";
  const hour = h12 ? (Number(parts.h) % 12) + (parts.p === "PM" ? 12 : 0) : Number(parts.h);
  return `${pad(hour)}:${parts.m}`;
}

/**
 * A time of day picked as hour, minute and (in 12-hour mode) AM or PM, following the
 * company's time format. The value is always 24-hour "HH:MM", or "" when empty.
 * With `emptyLabel` the time is optional and the hour list starts with that choice (e.g. "Off").
 */
export function TimeInput({
  id,
  value,
  onChange,
  required,
  emptyLabel,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  emptyLabel?: string;
  disabled?: boolean;
}) {
  const t = useT();
  const h12 = getTimeFormat() === "12h";
  const [parts, setParts] = useState<Parts>(() => parse(value, h12));
  const [seen, setSeen] = useState(value);
  // A new value from outside (a reset, or data loading): show it, unless it is what these parts already make.
  if (value !== seen) {
    setSeen(value);
    if (value !== compose(parts, h12)) setParts(parse(value, h12));
  }

  function update(patch: Partial<Parts>) {
    let next = { ...parts, ...patch };
    if (patch.h === "") next = { h: "", m: "", p: "" };
    else if (patch.h && !parts.h && !next.m) next.m = "00";
    setParts(next);
    const v = compose(next, h12);
    setSeen(v);
    if (v !== value) onChange(v);
  }

  // Once any part is chosen the rest are needed too, so half a time cannot be saved by mistake.
  const needed = !!required || !!(parts.h || parts.m || parts.p);
  // An optional time that is off shows only the first list.
  const off = !!emptyLabel && !parts.h;
  const blank = "--";
  return (
    <div className="time-input">
      <select id={id} aria-label={t("Hour")} value={parts.h} required={needed} disabled={disabled} onChange={(e) => update({ h: e.target.value })}>
        <option value="">{emptyLabel ?? blank}</option>
        {(h12 ? HOURS_12 : HOURS_24).map((h) => (
          <option key={h} value={h}>
            {h}
          </option>
        ))}
      </select>
      {!off && (
        <>
          <span aria-hidden="true">:</span>
          <select aria-label={t("Minute")} value={parts.m} required={needed} disabled={disabled} onChange={(e) => update({ m: e.target.value })}>
            <option value="">{blank}</option>
            {MINUTES.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          {h12 && (
            <select aria-label={t("AM or PM")} value={parts.p} required={needed} disabled={disabled} onChange={(e) => update({ p: e.target.value as Parts["p"] })}>
              <option value="">{blank}</option>
              <option value="AM">AM</option>
              <option value="PM">PM</option>
            </select>
          )}
        </>
      )}
    </div>
  );
}
