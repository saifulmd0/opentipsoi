import { useLocation } from "react-router-dom";
import { useCallback, useEffect, useState } from "react";
import { api, type Device, type Org } from "../api";
import { useT } from "../i18n";
import { useLive } from "../live";

export function DeviceStatus({ device }: { device: Device }) {
  const t = useT();
  if (device.status === "pending") return <span className="status pending">{t("Waiting for approval")}</span>;
  if (device.status === "blocked") return <span className="status blocked">{t("Blocked")}</span>;
  return device.online ? <span className="status online">{t("Online")}</span> : <span className="status">{t("Offline")}</span>;
}

/** All devices, kept current by the live feed. */
export function useDevices() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Device[]>("/api/devices")
      .then((d) => {
        setDevices(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(load, [load]);
  useLive((event) => {
    if (event.type === "devices") load();
  }, [load]);

  return { devices, error, reload: load };
}

/** Re-render every `ms` so relative times ("2 min ago") stay true. */
export function useTick(ms = 30_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

export function ErrorNotice({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="notice error" role="alert">
      {message}
    </p>
  );
}

/** Company structure (branches, departments, designations). */
export function useOrg() {
  const [org, setOrg] = useState<Org | null>(null);
  const load = useCallback(() => {
    api<Org>("/api/org").then(setOrg).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  return { org, reload: load };
}

/** On narrow screens the menu scrolls sideways: keep the current page's item in view. */
export function KeepActiveNavInView() {
  const { pathname } = useLocation();
  useEffect(() => {
    document.querySelector(".nav a.active")?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [pathname]);
  return null;
}

const AVATAR_COLOURS = [
  ["#e3f1ec", "#0b5a43"],
  ["#e6edfb", "#2148a0"],
  ["#fcf0dc", "#7a4500"],
  ["#f3e8fb", "#6a2c91"],
  ["#fde7ef", "#9a2152"],
  ["#e4f4f6", "#0e5f6b"],
];

/** Initials in a coloured circle; the colour follows the name, so it stays the same everywhere. */
export function Avatar({ name, photo }: { name: string; photo?: string | null }) {
  const initials = name
    .replace(/^(md\.?|mohammad|mst\.?)\s+/i, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [bg, fg] = AVATAR_COLOURS[h % AVATAR_COLOURS.length]!;
  if (photo) return <img className="avatar" src={photo} alt="" width={34} height={34} style={{ objectFit: "cover" }} />;
  return (
    <span className="avatar" style={{ background: bg, color: fg }} aria-hidden="true">
      {initials || "?"}
    </span>
  );
}
