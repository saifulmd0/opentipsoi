import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import { DeviceStatus, ErrorNotice, useDevices, useTick } from "../components/common";
import { deviceName, timeAgo } from "../format";
import { useT } from "../i18n";

export function Devices() {
  const t = useT();
  const now = useTick();
  const navigate = useNavigate();
  const { devices, error, reload } = useDevices();
  const { can } = useAuth();
  const [actionError, setActionError] = useState<string | null>(null);

  async function approve(serial: string) {
    setActionError(null);
    try {
      await api(`/api/devices/${encodeURIComponent(serial)}`, { method: "PATCH", body: { status: "approved" } });
      reload();
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Devices")}</h1>
          <p>
            {t("To add a device, set its server address to")} <code>ws://{window.location.hostname}:8088</code>{" "}
            {t("in the device's network menu. It shows up here and waits until you approve it.")}
          </p>
        </div>
      </div>
      <ErrorNotice message={error ?? actionError} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("Device")}</th>
              <th>{t("Status")}</th>
              <th>{t("Last heard")}</th>
              <th>{t("Connects from")}</th>
              <th className="num">
                <span className="visually-hidden">{t("Actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {devices?.length === 0 && (
              <tr>
                <td colSpan={5} className="empty">
                  {t("No device has connected yet.")}
                </td>
              </tr>
            )}
            {devices?.map((d) => (
              <tr key={d.serial} className="clickable" onClick={() => navigate(`/devices/${encodeURIComponent(d.serial)}`)}>
                <td>
                  <Link to={`/devices/${encodeURIComponent(d.serial)}`} onClick={(e) => e.stopPropagation()} style={{ fontWeight: 600, textDecoration: "none" }}>
                    {deviceName(d)}
                  </Link>
                  <div className="muted small">{d.name ? d.serial : d.terminalType ?? t("Tipsoi device")}</div>
                </td>
                <td>
                  <DeviceStatus device={d} />
                </td>
                <td>{timeAgo(d.lastSeenAt, now)}</td>
                <td className="muted">{d.lastRemoteAddress ?? "—"}</td>
                <td className="actions">
                  {d.status === "pending" && can("owner", "admin") && (
                    <button
                      className="primary"
                      onClick={(e) => {
                        e.stopPropagation();
                        void approve(d.serial);
                      }}
                    >
                      {t("Approve")}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
