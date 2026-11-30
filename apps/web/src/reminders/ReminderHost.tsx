import { useEffect, useState } from "react";
import { CallOverlay } from "./CallOverlay";
import { listRegisteredReminders } from "./model/create";
import { createReminderRuntime, type DueCall } from "./runtime";
import { NOTIFICATION_BODY } from "./notify";
import { routePath } from "../ui/routes";
function notifyBackgroundReminder(): void {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  new Notification("Sancho", { body: NOTIFICATION_BODY, tag: "sancho-reminder" });
}
export function ReminderHost(): React.JSX.Element | null { const [call, setCall] = useState<DueCall | null>(null); useEffect(() => { const runtime = createReminderRuntime({ now: Date.now, screen: () => window.location.pathname === routePath("emergency") ? "emergency" : "reminders", pageVisible: () => document.visibilityState === "visible", show: setCall, notify: notifyBackgroundReminder }); return runtime.start(); }, []); return call ? <CallOverlay instruction={call.instruction} text={call.text} dueAtISO={call.dueAtISO} onClose={() => setCall(null)} /> : null; }
export function hasReminders(): boolean { return listRegisteredReminders().length > 0; }
