import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Fonts are bundled with the app so it works on an office network with no internet.
import "@fontsource/instrument-sans/400.css";
import "@fontsource/instrument-sans/600.css";
import "@fontsource/instrument-sans/700.css";
import "@fontsource/bricolage-grotesque/latin-600.css";
import "@fontsource/bricolage-grotesque/latin-700.css";
import "@fontsource/hind-siliguri/bengali-400.css";
import "@fontsource/hind-siliguri/bengali-600.css";
import "./styles.css";
import { App } from "./App";
import { LangProvider } from "./i18n";
// Catches the browser's install prompt as early as possible.
import "./install";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LangProvider>
      <App />
    </LangProvider>
  </StrictMode>,
);

// Installable on phones. Only over HTTPS or on localhost; skipped elsewhere by the browser.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => undefined));
}
