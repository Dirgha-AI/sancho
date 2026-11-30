import { invokeNative, isNativeAndroid } from "./bridge";

export interface ReminderScheduleResult {
  readonly scheduled: boolean;
  readonly exact: boolean;
  readonly reason?: string | null;
  readonly notificationsGranted?: boolean;
}

export interface NativeAlarmReadiness {
  readonly exactAlarms: boolean;
  readonly notifications: boolean;
}

export const SanchoAlarms = {
  isNative: isNativeAndroid,
  async scheduleReminder(id: string, dueAtMs: number): Promise<ReminderScheduleResult> {
    if (!isNativeAndroid()) return { scheduled: false, exact: false, reason: "web_notification_fallback" };
    return invokeNative("SanchoAlarms", "scheduleReminder", { id, dueAtMs });
  },
  async cancelReminder(id: string): Promise<void> {
    if (!isNativeAndroid()) return;
    await invokeNative("SanchoAlarms", "cancelReminder", { id });
  },
  async clearAllReminders(): Promise<void> {
    if (!isNativeAndroid()) return;
    await invokeNative("SanchoAlarms", "clearAllReminders");
  },
  async readiness(): Promise<NativeAlarmReadiness> {
    if (!isNativeAndroid()) return { exactAlarms: false, notifications: typeof Notification !== "undefined" };
    return invokeNative("SanchoAlarms", "readiness");
  },
  async requestNotificationPermission(): Promise<"granted" | "denied"> {
    if (!isNativeAndroid()) {
      if (typeof Notification === "undefined") return "denied";
      return await Notification.requestPermission() === "granted" ? "granted" : "denied";
    }
    try {
      await invokeNative("SanchoAlarms", "requestNotificationPermission");
      return "granted";
    } catch {
      return "denied";
    }
  },
};
