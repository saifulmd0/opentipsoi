import { useEffect, useState } from "react";
import { useT } from "./i18n";

/** Chrome, Edge and Android's install prompt, which they offer once the page qualifies. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

// The prompt can come before React has drawn anything, so it is caught here, on load.
let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
window.addEventListener("beforeinstallprompt", (e) => {
  // Keep the browser's own banner away: the sidebar offers it instead.
  e.preventDefault();
  deferred = e as InstallPromptEvent;
  changed();
});
window.addEventListener("appinstalled", () => {
  deferred = null;
  installed = true;
  changed();
});

/** Running as an installed app rather than in a browser tab. */
const standalone = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
/** iPhone and iPad have no install prompt: Safari's Share menu adds the app to the home screen. */
const apple = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);

function useInstall() {
  const [, redraw] = useState(0);
  useEffect(() => {
    const l = () => redraw((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return {
    canPrompt: deferred !== null,
    apple: apple(),
    installed: installed || standalone(),
    async install() {
      const e = deferred;
      if (!e) return;
      await e.prompt();
      const { outcome } = await e.userChoice;
      // The prompt can be used once; the browser offers a new one later if it was dismissed.
      deferred = null;
      if (outcome === "accepted") installed = true;
      changed();
    },
  };
}

/** "Install app": opens the browser's install prompt, or on iPhone says how to add it. Hidden once installed. */
export function InstallApp({ className }: { className?: string }) {
  const t = useT();
  const { canPrompt, apple, installed, install } = useInstall();
  const [help, setHelp] = useState(false);
  if (installed || (!canPrompt && !apple)) return null;
  return (
    <div className={`install-app ${className ?? ""}`}>
      <button type="button" className="quiet" onClick={() => (canPrompt ? void install() : setHelp((h) => !h))} aria-expanded={canPrompt ? undefined : help}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 19h14" />
        </svg>
        {t("Install app")}
      </button>
      {help && <p className="small install-help">{t("In Safari, tap the Share button, then Add to Home Screen.")}</p>}
    </div>
  );
}
