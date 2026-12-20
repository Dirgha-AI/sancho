import { registerSW } from "virtual:pwa-register";
import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { loadCatalog } from "./i18n/catalogs";
import { startupLanguageTag } from "./i18n/useStrings";
import { classifyDevice, degradationFor, applyDeviceProfile, readDeviceSignals } from "./platform/device-profile";
import { isRecordingActive } from "./shell/recording";
import { setUpdateAction, createUpdateGate } from "./pwa/update";
import "./ui/theme.css";

// Low-end phones get fewer animations and one upload at a time; the plan is
// published as data attributes so CSS and components read the same decision.
const deviceSignals = readDeviceSignals(navigator, (query) => window.matchMedia(query));
applyDeviceProfile(document.documentElement, degradationFor(classifyDevice(deviceSignals), deviceSignals));

const updateGate = createUpdateGate(isRecordingActive, () => window.dispatchEvent(new Event("pwa-update-available")));
const updateSW = registerSW({ immediate: true, onNeedRefresh: updateGate.onNeedRefresh });
setUpdateAction(async () => { await updateSW(true); });
window.addEventListener("recordingstatechange", updateGate.onRecordingStopped);

// Browsers only re-check sw.js occasionally and the edge can cache it for
// hours; poll registration.update() (bypasses HTTP cache) so installed
// phones pick up new builds within a minute instead of serving stale ones.
const checkForSwUpdate = (): void => {
  void navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => undefined);
};
window.addEventListener("focus", checkForSwUpdate);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkForSwUpdate();
});
setInterval(checkForSwUpdate, 60000);

const container = document.getElementById("root");
if (!container) {
  throw new Error("Missing #root element in index.html");
}

/** Shown only while a non-eager locale catalog is still arriving. */
function StartupSplash(): React.JSX.Element {
  return (
    <p role="status" className="grid min-h-dvh place-items-center p-6 text-base text-muted-foreground">
      Loading Sancho…
    </p>
  );
}

const root = createRoot(container);

// Fetch the stored locale's catalog before the first render, so a returning
// reader never sees a flash of English. en/hi are eager and resolve without a
// network round trip; the Suspense boundary covers any later language switch
// that renders before its catalog settles.
void loadCatalog(startupLanguageTag()).then(() => {
  root.render(
    <StrictMode>
      <Suspense fallback={<StartupSplash />}>
        <App />
      </Suspense>
    </StrictMode>,
  );
});
