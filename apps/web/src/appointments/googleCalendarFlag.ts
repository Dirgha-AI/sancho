/**
 * Dark-launch gate for Google Calendar sync (PR-6a).
 *
 * Sync stays OFF unless `VITE_GOOGLE_CALENDAR_ENABLED` is exactly `"true"`
 * (trimmed, case-insensitive) at build time. Unset / `"false"` / anything
 * else means: Settings never mounts the Google section, the OAuth callback
 * route renders not-found, no Google module is lazily loaded, and the
 * zero-auth quick-add / `.ics` paths from PR-2 remain the only calendar
 * integration. This module is intentionally dependency-free so the gate can
 * be checked in `ui/screens.tsx` / `SettingsScreen.tsx` without pulling the
 * Google code into the eager bundle.
 */
export function isGoogleCalendarEnabled(value: string | undefined | null): boolean {
  return (value ?? "").trim().toLowerCase() === "true";
}

/** Build-time flag value read by eager screens (never by the lazy Google chunk). */
export function googleCalendarEnabledFromBuildEnv(env: {
  readonly VITE_GOOGLE_CALENDAR_ENABLED?: string;
}): boolean {
  return isGoogleCalendarEnabled(env.VITE_GOOGLE_CALENDAR_ENABLED);
}
