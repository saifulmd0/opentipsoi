import { useEffect, useState } from "react";
import { api } from "../api";
import { useLang, useT } from "../i18n";
import { ErrorNotice } from "./common";

/**
 * Punch alerts by Web Push: a notification for every punch on this phone or
 * computer, sent by the server, so it arrives whether OpenTipsoi is open or not.
 * Each person turns them on for each device they want them on.
 */

/** Web Push on this browser. On an iPhone or iPad only in the installed app (iOS 16.4 or later). */
const supported = () => "serviceWorker" in navigator && "PushManager" in window && typeof Notification !== "undefined";
const apple = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);

/** The service worker, which receives the alerts. Registered by main.tsx in the built app. */
async function worker(): Promise<ServiceWorkerRegistration> {
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 8000))]);
  if (!reg) throw new Error("This page has no service worker. Open OpenTipsoi through its normal address (https).");
  return reg;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function save(sub: PushSubscription, lang: string) {
  const json = sub.toJSON();
  await api("/api/push/subscriptions", { method: "POST", body: { endpoint: json.endpoint, keys: json.keys, lang } });
}

/** My account: turn punch alerts on or off for this device. */
export function PunchAlertsSetting() {
  const t = useT();
  const { lang } = useLang();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const blocked = supported() && Notification.permission === "denied";

  // Is this device signed up for me? Keep its alert language in step with the screen's.
  useEffect(() => {
    if (!supported()) return setOn(false);
    let stop = false;
    void (async () => {
      const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
      if (!sub) return !stop && setOn(false);
      const { subscribed } = await api<{ subscribed: boolean }>("/api/push/subscriptions/check", { method: "POST", body: { endpoint: sub.endpoint } });
      if (subscribed) await save(sub, lang);
      if (!stop) setOn(subscribed && Notification.permission === "granted");
    })().catch(() => !stop && setOn(false));
    return () => {
      stop = true;
    };
  }, [lang]);

  async function turnOn() {
    const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (permission !== "granted") throw new Error(t("Alerts are blocked for this site. Allow notifications in the browser's site settings, then try again."));
    const reg = await worker();
    const { publicKey } = await api<{ publicKey: string }>("/api/push/key");
    // Start clean: an old sign-up may be for another server key or another person.
    await (await reg.pushManager.getSubscription())?.unsubscribe();
    // The browser asks its push service (Google's, Mozilla's, Apple's) for an address; give up after 30 seconds.
    const sub = await Promise.race([
      reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }),
      new Promise<never>((_, fail) => setTimeout(() => fail(new Error(t("This browser could not reach its alert service. Check the internet connection and try again."))), 30_000)),
    ]);
    await save(sub, lang);
    setOn(true);
    setNote(t("Alerts are on for this device."));
  }

  async function turnOff() {
    const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
    if (sub) {
      await api("/api/push/subscriptions", { method: "DELETE", body: { endpoint: sub.endpoint } });
      await sub.unsubscribe();
    }
    setOn(false);
    setNote(null);
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  async function test() {
    const r = await api<{ sent: number; failed: number }>("/api/push/test", { method: "POST" });
    setNote(r.sent > 0 ? t("Test alert sent to {n} of your devices.", { n: r.sent }) : t("No test alert could be sent. Turn alerts off and on again."));
  }

  return (
    <section className="surface" style={{ marginTop: "1rem" }}>
      <h2 className="legend">{t("Punch alerts")}</h2>
      {!supported() ? (
        <p className="muted small">
          {apple()
            ? t("On an iPhone or iPad, install OpenTipsoi first (Share, then Add to Home Screen), open it from the home screen, and turn alerts on there.")
            : t("This browser cannot receive alerts. Use Chrome, Edge, Firefox or Safari.")}
        </p>
      ) : (
        <>
          <label className="check">
            <input type="checkbox" checked={!!on} disabled={busy || on === null} onChange={(e) => void run(e.target.checked ? turnOn : turnOff)} />
            <span>{t("Alert me on this device for every punch")}</span>
          </label>
          <p className="hint">{t("A notification with the person's name and time for each punch on the devices and from the portal, even when OpenTipsoi is closed. Only for you, on this device. Turn it on for each phone or computer you want alerts on.")}</p>
          {on && (
            <button type="button" className="quiet" disabled={busy} onClick={() => void run(test)}>
              {t("Send a test alert")}
            </button>
          )}
          {note && <p className="small" role="status">{note}</p>}
          {blocked && !error && <p className="notice waiting small">{t("Alerts are blocked for this site. Allow notifications in the browser's site settings, then try again.")}</p>}
          <ErrorNotice message={error} />
        </>
      )}
    </section>
  );
}
