import { registerSW } from "virtual:pwa-register";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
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

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
