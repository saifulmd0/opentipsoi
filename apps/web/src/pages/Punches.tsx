import { useCallback, useEffect, useMemo, useState } from "react";
import { downloadXlsx } from "../xlsx";
import { api, type Punch } from "../api";
import { ErrorNotice, useDevices } from "../components/common";
import { attendLabel, dayKey, dayRange, deviceName, formatTime, timeCell, verifyLabel } from "../format";
import { useT } from "../i18n";
import { useLive } from "../live";

export function Punches() {
  const t = useT();
  const { devices } = useDevices();
  const [day, setDay] = useState(dayKey(new Date()));
  const [serial, setSerial] = useState("");
  const [search, setSearch] = useState("");
  const [punches, setPunches] = useState<Punch[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!day) return;
    const { from, to } = dayRange(day);
    const params = new URLSearchParams({ from, to, limit: "5000" });
    if (serial) params.set("device", serial);
    api<Punch[]>(`/api/punches?${params}`)
      .then((p) => {
        setPunches(p);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [day, serial]);
  useEffect(load, [load]);
  useLive((e) => {
    if (e.type === "punch" && day === dayKey(new Date())) load();
  }, [day, load]);

  const byId = useMemo(() => new Map((devices ?? []).map((d) => [d.id, d])), [devices]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || !punches) return punches;
    return punches.filter((p) => p.deviceUserId === q || (p.userName ?? "").toLowerCase().includes(q));
  }, [punches, search]);

  function exportCsv() {
    if (!shown) return;
    const rows = [
      ["Date", "Time", "ID", "Name", "Type", "Method", "Device"],
      ...shown
        .slice()
        .reverse()
        .map((p) => [
          day,
          timeCell(p.punchedAt),
          p.deviceUserId,
          p.userName ?? "",
          attendLabel(p.attendStatus),
          verifyLabel(p.verifyMode),
          byId.get(p.deviceId) ? deviceName(byId.get(p.deviceId)!) : "",
        ]),
    ];
    downloadXlsx(`punches-${day}.csv`, rows);
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Punches")}</h1>
          <p>{t("Every punch exactly as the devices reported it. For late, absent and hours worked, see Attendance.")}</p>
        </div>
        <button onClick={exportCsv} disabled={!shown?.length}>
          {t("Download Excel")}
        </button>
      </div>

      <div className="filters">
        <div className="field">
          <label htmlFor="f-day">{t("Day")}</label>
          <input id="f-day" type="date" value={day} max={dayKey(new Date())} onChange={(e) => setDay(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="f-device">{t("Device")}</label>
          <select id="f-device" value={serial} onChange={(e) => setSerial(e.target.value)}>
            <option value="">{t("All devices")}</option>
            {devices?.map((d) => (
              <option key={d.serial} value={d.serial}>
                {deviceName(d)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="f-search">{t("Person")}</label>
          <input id="f-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("Name or ID")} />
        </div>
      </div>

      <ErrorNotice message={error} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("Time")}</th>
              <th>{t("Name")}</th>
              <th className="num">ID</th>
              <th>{t("Type")}</th>
              <th>{t("Method")}</th>
              <th>{t("Device")}</th>
            </tr>
          </thead>
          <tbody>
            {shown?.length === 0 && (
              <tr>
                <td colSpan={6} className="empty">
                  {search ? t("No punches match that name or ID on this day.") : t("No punches on this day.")}
                </td>
              </tr>
            )}
            {shown?.map((p) => {
              const device = byId.get(p.deviceId);
              return (
                <tr key={p.id}>
                  <td>{formatTime(p.punchedAt)}</td>
                  <td>
                    {p.userName ?? <span className="muted">{t("Unknown")}</span>}
                    {p.userNameBn && <div className="muted small">{p.userNameBn}</div>}
                  </td>
                  <td className="num">{p.deviceUserId}</td>
                  <td>{t(attendLabel(p.attendStatus))}</td>
                  <td>{t(verifyLabel(p.verifyMode))}</td>
                  <td className="muted">{device ? deviceName(device) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {shown && shown.length > 0 && (
        <p className="muted small" style={{ marginTop: "0.5rem" }}>
          {t(shown.length === 1 ? "{n} punch" : "{n} punches", { n: shown.length })}
        </p>
      )}
    </>
  );
}
