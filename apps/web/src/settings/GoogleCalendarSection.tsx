import { useCallback, useEffect, useRef, useState } from "react";
import type * as React from "react";
import { CalendarCheck } from "@phosphor-icons/react";
import { useStrings } from "../i18n/useStrings";
import { Button } from "../ui/button";
import { InfoTip } from "../ui/InfoTip";
import { Link } from "../ui/router";
import { routePath } from "../ui/routes";
import { sanitizeAppointmentForLive, type ClinicAppointment } from "../appointments/store";
import type { AppointmentVault } from "../appointments/vault";
import {
  createMemoryPendingAuthStore,
  openGoogleCalendarVault,
  parseOAuthRedirect,
  useGoogleCalendarSync,
  type GoogleCalendarVault,
  type GoogleOAuthConfig,
  type GoogleSyncConnectionStatus,
  type GoogleSyncHookConflict,
  type GoogleSyncResult,
  type PendingAuth,
  type PendingAuthStore,
  type UseGoogleCalendarSyncResult,
} from "../appointments/googleCalendar";
import type { GoogleConnectionContext } from "../appointments/sync";
import { isGoogleCalendarEnabled } from "../appointments/googleCalendarFlag";

/**
 * Settings wiring for the merged Google Calendar sync engine
 * (`appointments/googleCalendar.ts`, header steps 1-5). Renders connection
 * status from the hook, Connect / Sync now / Disconnect controls, the last
 * sync outcome, and any sync conflicts. Also hosts the OAuth callback
 * screen mounted at `/auth/google-callback` by `ui/screens.tsx`.
 *
 * Configuration: dark by default — `VITE_GOOGLE_CALENDAR_ENABLED` must be
 * exactly `"true"` AND `VITE_GOOGLE_CALENDAR_CLIENT_ID` must be non-blank,
 * otherwise the section is honestly not-configured (and `SettingsScreen`
 * does not mount it at all). Optional `VITE_GOOGLE_CALENDAR_REDIRECT_URI`
 * defaults to `<origin>/auth/google-callback`. No secret is involved:
 * this is a browser PKCE public client.
 *
 * Strings follow `SettingsScreen.tsx`: English/Hindi inline via
 * `useStrings()` (ta/ar fall back to English until translated).
 */

/** Path the OAuth callback route is mounted at (see `ui/screens.tsx`). */
export const GOOGLE_CALENDAR_CALLBACK_PATH = "/auth/google-callback";

/** sessionStorage key for the short-lived PKCE verifier + state ONLY (never tokens). */
export const GOOGLE_PENDING_AUTH_STORAGE_KEY = "sancho.gcal.pending-auth.v1";

// ---------------------------------------------------------------------------
// Config from build env (OIDC pattern: blank counts as unset)
// ---------------------------------------------------------------------------

export interface GoogleCalendarWebEnv {
  readonly VITE_GOOGLE_CALENDAR_ENABLED?: string;
  readonly VITE_GOOGLE_CALENDAR_CLIENT_ID?: string;
  readonly VITE_GOOGLE_CALENDAR_REDIRECT_URI?: string;
}

function blankToUndefined(value: string | undefined): string | undefined {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function googleCalendarConfigFromEnv(
  env: GoogleCalendarWebEnv,
  origin?: string,
): GoogleOAuthConfig | undefined {
  // Feature flag first (PR-6a dark merge): unset/false ⇒ no config, no
  // Google code paths, whatever client id happens to be present.
  if (!isGoogleCalendarEnabled(env.VITE_GOOGLE_CALENDAR_ENABLED)) return undefined;
  const clientId = blankToUndefined(env.VITE_GOOGLE_CALENDAR_CLIENT_ID);
  if (clientId === undefined) return undefined;
  const redirectOverride = blankToUndefined(env.VITE_GOOGLE_CALENDAR_REDIRECT_URI);
  const usableOrigin = origin !== undefined && origin !== "" && origin !== "null" ? origin.replace(/\/+$/, "") : undefined;
  return {
    clientId,
    redirectUri: redirectOverride ?? (usableOrigin !== undefined ? `${usableOrigin}${GOOGLE_CALENDAR_CALLBACK_PATH}` : GOOGLE_CALENDAR_CALLBACK_PATH),
  };
}

function importMetaEnv(): GoogleCalendarWebEnv {
  return {
    VITE_GOOGLE_CALENDAR_ENABLED: import.meta.env.VITE_GOOGLE_CALENDAR_ENABLED,
    VITE_GOOGLE_CALENDAR_CLIENT_ID: import.meta.env.VITE_GOOGLE_CALENDAR_CLIENT_ID,
    VITE_GOOGLE_CALENDAR_REDIRECT_URI: import.meta.env.VITE_GOOGLE_CALENDAR_REDIRECT_URI,
  };
}

/** Runtime config from the Vite build env; undefined until a client id is provisioned. */
export function defaultGoogleCalendarConfig(): GoogleOAuthConfig | undefined {
  const origin = typeof window === "undefined" ? undefined : window.location.origin;
  return googleCalendarConfigFromEnv(importMetaEnv(), origin);
}

// ---------------------------------------------------------------------------
// Pending-auth store over tab-scoped storage (header step 3)
// ---------------------------------------------------------------------------

type PendingAuthStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function isPendingAuth(value: unknown): value is PendingAuth {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as PendingAuth).codeVerifier === "string" &&
    (value as PendingAuth).codeVerifier.length > 0 &&
    typeof (value as PendingAuth).state === "string" &&
    (value as PendingAuth).state.length > 0
  );
}

/**
 * `PendingAuthStore` backed by tab-scoped storage so the PKCE verifier and
 * OAuth state survive the full-page redirect to Google and back. Holds ONLY
 * those two short-lived values — never tokens (those stay in the sealed
 * vault). Falls back to in-memory storage when storage is unavailable or
 * throws (private windows, sandboxed frames).
 */
export function createSessionPendingAuthStore(storage: PendingAuthStorageLike | null | undefined): PendingAuthStore {
  const memory = createMemoryPendingAuthStore();
  if (storage === null || storage === undefined) return memory;
  return {
    load() {
      try {
        const raw = storage.getItem(GOOGLE_PENDING_AUTH_STORAGE_KEY);
        if (raw === null) return memory.load();
        const parsed: unknown = JSON.parse(raw);
        return isPendingAuth(parsed) ? { codeVerifier: parsed.codeVerifier, state: parsed.state } : null;
      } catch {
        return memory.load();
      }
    },
    save(pending) {
      try {
        storage.setItem(GOOGLE_PENDING_AUTH_STORAGE_KEY, JSON.stringify(pending));
      } catch {
        memory.save(pending);
      }
    },
    clear() {
      try {
        storage.removeItem(GOOGLE_PENDING_AUTH_STORAGE_KEY);
      } catch {
        // Nothing durable to clear.
      }
      memory.clear();
    },
  };
}

export function browserPendingAuthStore(): PendingAuthStore {
  let storage: Storage | null = null;
  try {
    storage = typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    storage = null;
  }
  return createSessionPendingAuthStore(storage);
}

// ---------------------------------------------------------------------------
// Pure view model: hook state -> what the section may show/enable
// ---------------------------------------------------------------------------

export type GoogleSyncFailureReason = Extract<GoogleSyncResult, { readonly ok: false }>["reason"];

export interface GoogleCalendarViewInput {
  readonly status: GoogleSyncConnectionStatus;
  readonly configured: boolean;
  /** Sealed Google vault resolved; Connect/Sync wait for it (hook latches its vault). */
  readonly vaultReady: boolean;
  /** Appointment vault list loaded; Sync now stays off until then (never sync an unknown list). */
  readonly appointmentsLoaded: boolean;
  readonly lastResult: GoogleSyncResult | null;
  readonly conflicts: readonly GoogleSyncHookConflict[];
}

export interface GoogleCalendarConflictRow {
  readonly key: string;
  readonly title: string;
  readonly winner: "local" | "remote";
  readonly localUpdatedAt: string;
  readonly remoteUpdatedAt: string;
}

export interface GoogleCalendarView {
  readonly configured: boolean;
  readonly statusKind: GoogleSyncConnectionStatus;
  readonly busy: boolean;
  readonly canConnect: boolean;
  readonly canSync: boolean;
  readonly canDisconnect: boolean;
  readonly noticeReason: GoogleSyncFailureReason | null;
  readonly lastSyncOk: boolean;
  readonly lastSyncCompletedOps: number | null;
  readonly conflictRows: readonly GoogleCalendarConflictRow[];
}

export function googleCalendarViewModel(input: GoogleCalendarViewInput): GoogleCalendarView {
  // Unconfigured wins over any hook status: without a client id there is
  // nothing to connect to, whatever a stale hook instance claims.
  const statusKind: GoogleSyncConnectionStatus = input.configured ? input.status : "not_configured";
  const busy = statusKind === "connecting" || statusKind === "syncing";
  return {
    configured: input.configured,
    statusKind,
    busy,
    canConnect: input.configured && input.vaultReady && (statusKind === "disconnected" || statusKind === "error"),
    canSync: input.configured && input.vaultReady && input.appointmentsLoaded && statusKind === "connected",
    canDisconnect: input.configured && input.vaultReady && (statusKind === "connected" || statusKind === "error"),
    noticeReason: input.lastResult !== null && !input.lastResult.ok ? input.lastResult.reason : null,
    lastSyncOk: input.lastResult?.ok ?? false,
    lastSyncCompletedOps: input.lastResult?.ok ? input.lastResult.plan.create.length + input.lastResult.plan.update.length + input.lastResult.plan.deleteRemote.length : null,
    conflictRows: input.conflicts.map((conflict) => ({
      key: conflict.googleEventId,
      title: conflict.appointment !== undefined
        ? `${conflict.appointment.doctorName} · ${conflict.appointment.dateISO} ${conflict.appointment.timeSlot}`
        : "An appointment",
      winner: conflict.winner,
      localUpdatedAt: conflict.localUpdatedAt,
      remoteUpdatedAt: conflict.remoteUpdatedAt,
    })),
  };
}

// ---------------------------------------------------------------------------
// Connect / callback helpers (exported so hosts and tests drive them directly)
// ---------------------------------------------------------------------------

export type GoogleSyncLike = Pick<UseGoogleCalendarSyncResult, "connect" | "handleRedirect" | "syncNow" | "disconnect">;

/**
 * Starts the OAuth flow through the hook and navigates to the returned
 * authorization URL. A null URL (not configured) navigates nowhere.
 */
export async function startGoogleConnect(
  sync: Pick<GoogleSyncLike, "connect">,
  assign: (url: string) => void,
): Promise<string | null> {
  const url = await sync.connect();
  if (url !== null) assign(url);
  return url;
}

let callbackAttempt: { readonly href: string; readonly promise: Promise<boolean> } | null = null;

/** Test seam: clears the once-guard between cases. */
export function resetGoogleCalendarCallbackOnceGuard(): void {
  callbackAttempt = null;
}

/**
 * Completes the OAuth callback exactly once per href and navigates on
 * success. The guard matters under React StrictMode (double effects in
 * dev) and double mounts: authorization codes are single-use, so a second
 * exchange would fail. Concurrent/later calls for the same href share the
 * first attempt's promise.
 */
export async function completeGoogleCalendarCallbackOnce(
  sync: Pick<GoogleSyncLike, "handleRedirect">,
  href: string,
  navigate: () => void,
): Promise<boolean> {
  if (callbackAttempt?.href === href) return callbackAttempt.promise;
  const promise = (async (): Promise<boolean> => {
    const ok = await sync.handleRedirect(href);
    if (ok) navigate();
    return ok;
  })();
  callbackAttempt = { href, promise };
  return promise;
}

/** Parses OAuth callback params (code/state/error) from a callback href. */
export function parseGoogleCalendarCallback(href: string): ReturnType<typeof parseOAuthRedirect> {
  return parseOAuthRedirect(href);
}

/** True when the href carries an OAuth result (a code, or a provider error). */
export function hasGoogleCalendarCallbackParams(href: string): boolean {
  const parsed = parseOAuthRedirect(href);
  return parsed.ok || parsed.error !== "missing_code";
}

// ---------------------------------------------------------------------------
// Strings (SettingsScreen pattern: en/hi inline; other languages use en)
// ---------------------------------------------------------------------------

const STRINGS = {
  en: {
    heading: "Google Calendar",
    helpLabel: "About Google Calendar sync",
    helpBody: "Two-way sync between your appointments on this device and your Google Calendar. Sancho only asks for the calendar.events scope, and tokens stay encrypted on this device.",
    blurb: "Keep your appointments in sync with Google Calendar, both ways.",
    notConfigured: "Google Calendar sync is not set up yet. It needs a Google sign-in issued by your clinic — there is nothing to do here for now.",
    loading: "Opening encrypted storage on this device…",
    loadError: "Your appointments or Google sign-in could not be opened on this device, so sync is unavailable. Nothing was changed.",
    appointmentsError: "Your appointments could not be loaded on this device, so sync is paused. Nothing was changed.",
    connect: "Connect Google Calendar",
    syncNow: "Sync now",
    disconnect: "Disconnect",
    statusNotConfigured: "Not set up",
    statusDisconnected: "Not connected",
    statusConnecting: "Opening Google sign-in…",
    statusConnected: "Connected",
    statusSyncing: "Syncing…",
    statusError: "Something went wrong",
    lastSyncNever: "Not synced yet on this device.",
    lastSyncAt: "Last synced",
    lastSyncOk: "Last sync finished.",
    changesPushed: "change(s) sent to Google",
    noticeNetwork: "You seem to be offline. Nothing was changed — sync again when the connection returns.",
    noticeUnauthenticated: "Your Google sign-in has expired. Reconnect to sync again.",
    noticeTokenExpired: "Google asked for a fresh sync. Sync again to continue.",
    noticeHttp: "Google rejected the last sync. Nothing was changed; try again.",
    noticeNotConfigured: "Google Calendar sync is not set up on this device.",
    disconnectNote: "Disconnecting removes Sancho's access at Google and the sign-in on this device. Events already in Google Calendar are not deleted.",
    revokeFailed: "Google could not be reached to remove Sancho's access, but it was removed from this device. To finish, remove Sancho's access in your Google Account permissions.",
    conflictsHeading: "Sync conflicts need a look",
    conflictsNote: "Both sides changed the same appointment. The newer version was kept; check your appointments list.",
    keptYours: "Kept yours",
    keptGoogles: "Kept Google's",
    yours: "this device",
    googles: "Google",
    callbackPending: "Finishing Google sign-in…",
    callbackDone: "Google Calendar connected. Taking you back to Settings…",
    callbackFailed: "Google sign-in could not be finished. Nothing was changed — try connecting again from Settings.",
    backToSettings: "Back to Settings",
    working: "Working…",
  },
  hi: {
    heading: "Google Calendar",
    helpLabel: "Google Calendar सिंक के बारे में",
    helpBody: "इस डिवाइस पर आपके अपॉइंटमेंट और आपके Google Calendar के बीच दो-तरफ़ा सिंक। साँचो केवल calendar.events अनुमति माँगता है, और टोकन इस डिवाइस पर एन्क्रिप्टेड रहते हैं।",
    blurb: "अपने अपॉइंटमेंट को Google Calendar के साथ दोनों तरफ़ सिंक करें।",
    notConfigured: "Google Calendar सिंक अभी सेट नहीं है। इसके लिए आपके क्लिनिक द्वारा दी गई Google साइन-इन ज़रूरी है — फ़िलहाल यहाँ कुछ करने की ज़रूरत नहीं है।",
    loading: "इस डिवाइस पर एन्क्रिप्टेड स्टोरेज खोला जा रहा है…",
    loadError: "आपके अपॉइंटमेंट या Google साइन-इन इस डिवाइस पर नहीं खुले, इसलिए सिंक उपलब्ध नहीं है। कुछ भी नहीं बदला गया।",
    appointmentsError: "आपके अपॉइंटमेंट इस डिवाइस पर लोड नहीं हुए, इसलिए सिंक रुका है। कुछ भी नहीं बदला गया।",
    connect: "Google Calendar जोड़ें",
    syncNow: "अभी सिंक करें",
    disconnect: "डिसकनेक्ट करें",
    statusNotConfigured: "सेट नहीं है",
    statusDisconnected: "जुड़ा नहीं है",
    statusConnecting: "Google साइन-इन खोला जा रहा है…",
    statusConnected: "जुड़ा है",
    statusSyncing: "सिंक हो रहा है…",
    statusError: "कुछ गड़बड़ हुई",
    lastSyncNever: "इस डिवाइस पर अभी सिंक नहीं हुआ है।",
    lastSyncAt: "आख़िरी सिंक",
    lastSyncOk: "आख़िरी सिंक पूरा हुआ।",
    changesPushed: "बदलाव Google को भेजा गया",
    noticeNetwork: "आप ऑफ़लाइन लगते हैं। कुछ भी नहीं बदला गया — कनेक्शन लौटने पर फिर सिंक करें।",
    noticeUnauthenticated: "आपका Google साइन-इन समाप्त हो गया है। फिर सिंक करने के लिए दोबारा जोड़ें।",
    noticeTokenExpired: "Google ने नया सिंक माँगा है। जारी रखने के लिए फिर सिंक करें।",
    noticeHttp: "Google ने आख़िरी सिंक नहीं माना। कुछ भी नहीं बदला गया; फिर कोशिश करें।",
    noticeNotConfigured: "इस डिवाइस पर Google Calendar सिंक सेट नहीं है।",
    disconnectNote: "डिसकनेक्ट करने से Google पर साँचो की पहुँच और इस डिवाइस से साइन-इन हटता है। Google Calendar में मौजूद इवेंट हटाए नहीं जाते।",
    revokeFailed: "Google से संपर्क नहीं हो सका, इसलिए वहाँ से साँचो की पहुँच नहीं हटाई जा सकी — लेकिन इस डिवाइस से हट गई है। पूरी तरह हटाने के लिए अपने Google Account की अनुमतियों में साँचो की पहुँच हटाएँ।",
    conflictsHeading: "सिंक विवादों पर नज़र डालें",
    conflictsNote: "दोनों तरफ़ एक ही अपॉइंटमेंट बदला गया था। नया संस्करण रखा गया; अपनी अपॉइंटमेंट सूची देखें।",
    keptYours: "आपका रखा गया",
    keptGoogles: "Google का रखा गया",
    yours: "यह डिवाइस",
    googles: "Google",
    callbackPending: "Google साइन-इन पूरा किया जा रहा है…",
    callbackDone: "Google Calendar जुड़ गया। सेटिंग्स पर ले जाया जा रहा है…",
    callbackFailed: "Google साइन-इन पूरा नहीं हो सका। कुछ भी नहीं बदला गया — सेटिंग्स से फिर जोड़ने की कोशिश करें।",
    backToSettings: "सेटिंग्स पर वापस",
    working: "काम हो रहा है…",
  },
} as const;

type Strings = { [K in keyof (typeof STRINGS)["en"]]: string };

function stringsFor(isHindi: boolean): Strings {
  return isHindi ? STRINGS.hi : STRINGS.en;
}

function statusLabel(strings: Strings, view: GoogleCalendarView): string {
  switch (view.statusKind) {
    case "not_configured": return strings.statusNotConfigured;
    case "disconnected": return strings.statusDisconnected;
    case "connecting": return strings.statusConnecting;
    case "connected": return strings.statusConnected;
    case "syncing": return strings.statusSyncing;
    case "error": return strings.statusError;
  }
}

function noticeLabel(strings: Strings, view: GoogleCalendarView): string | null {
  switch (view.noticeReason) {
    case "network_error": return strings.noticeNetwork;
    case "unauthenticated": return strings.noticeUnauthenticated;
    case "sync_token_expired": return strings.noticeTokenExpired;
    case "http_error": return strings.noticeHttp;
    case "not_configured": return strings.noticeNotConfigured;
    default: return null;
  }
}

function formatSyncTime(iso: string, isHindi: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(isHindi ? "hi-IN" : "en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

// ---------------------------------------------------------------------------
// Presentational view (pure props; static-markup testable)
// ---------------------------------------------------------------------------

export interface GoogleCalendarStatusViewProps {
  readonly sync: UseGoogleCalendarSyncResult;
  readonly view: GoogleCalendarView;
  readonly isHindi: boolean;
  readonly lastSyncedAtIso: string | null;
  readonly loadError: boolean;
  readonly appointmentsError: boolean;
  /** Last disconnect cleared locally but Google revocation failed (design §3.3.1). */
  readonly revokeFailed?: boolean;
  readonly busy: boolean;
  readonly onConnect: () => void;
  readonly onSyncNow: () => void;
  readonly onDisconnect: () => void;
}

export function GoogleCalendarStatusView({
  view,
  isHindi,
  lastSyncedAtIso,
  loadError,
  appointmentsError,
  revokeFailed = false,
  busy,
  onConnect,
  onSyncNow,
  onDisconnect,
}: GoogleCalendarStatusViewProps): React.JSX.Element {
  const strings = stringsFor(isHindi);
  const notice = noticeLabel(strings, view);
  return (
    <section aria-labelledby="google-calendar-heading" className="grid gap-4 rounded-2xl border border-border bg-card p-5 shadow-soft">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CalendarCheck size={20} weight="duotone" className="text-primary" aria-hidden="true" />
          <h2 id="google-calendar-heading" className="text-xl font-semibold">{strings.heading}</h2>
        </div>
        <InfoTip label={strings.helpLabel} body={strings.helpBody} />
      </div>

      <p className="text-sm text-muted-foreground">{strings.blurb}</p>

      <p role="status" aria-live="polite" className="text-sm font-medium">
        {statusLabel(strings, view)}
        {lastSyncedAtIso !== null ? (
          <span className="font-normal text-muted-foreground"> · {strings.lastSyncAt} {formatSyncTime(lastSyncedAtIso, isHindi)}</span>
        ) : null}
      </p>

      {loadError ? (
        <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">{strings.loadError}</p>
      ) : null}
      {appointmentsError && !loadError ? (
        <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">{strings.appointmentsError}</p>
      ) : null}

      {!view.configured ? (
        <p className="text-sm text-muted-foreground">{strings.notConfigured}</p>
      ) : null}

      <div className="flex flex-wrap gap-3">
        <Button variant="default" onClick={onConnect} disabled={!view.canConnect || busy}>
          {busy ? strings.working : strings.connect}
        </Button>
        <Button variant="outline" onClick={onSyncNow} disabled={!view.canSync || busy}>
          {strings.syncNow}
        </Button>
        <Button variant="ghost" onClick={onDisconnect} disabled={!view.canDisconnect || busy}>
          {strings.disconnect}
        </Button>
      </div>

      {view.configured ? (
        <p className="text-sm text-muted-foreground">{strings.disconnectNote}</p>
      ) : null}

      {revokeFailed ? (
        <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">{strings.revokeFailed}</p>
      ) : null}

      {view.lastSyncOk && view.lastSyncCompletedOps !== null ? (
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {strings.lastSyncOk} {view.lastSyncCompletedOps > 0 ? `${view.lastSyncCompletedOps} ${strings.changesPushed}.` : ""}
        </p>
      ) : null}
      {notice !== null ? (
        <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">{notice}</p>
      ) : null}

      {view.conflictRows.length > 0 ? (
        <div className="grid gap-2">
          <h3 className="text-base font-semibold">{strings.conflictsHeading}</h3>
          <p className="text-sm text-muted-foreground">{strings.conflictsNote}</p>
          <ul className="grid gap-2">
            {view.conflictRows.map((row) => (
              <li key={row.key} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>{row.title}</span>
                <span className="font-medium text-muted-foreground">
                  {row.winner === "local" ? strings.keptYours : strings.keptGoogles}
                  {` · ${strings.yours} ${formatSyncTime(row.localUpdatedAt, isHindi)} · ${strings.googles} ${formatSyncTime(row.remoteUpdatedAt, isHindi)}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Controls: own last-sync time + busy state around hook actions
// ---------------------------------------------------------------------------

interface GoogleCalendarControlsProps {
  readonly sync: UseGoogleCalendarSyncResult;
  readonly configured: boolean;
  readonly vaultReady: boolean;
  readonly appointmentsLoaded: boolean;
  readonly loadError: boolean;
  readonly appointmentsError: boolean;
}

function GoogleCalendarControls({
  sync,
  configured,
  vaultReady,
  appointmentsLoaded,
  loadError,
  appointmentsError,
}: GoogleCalendarControlsProps): React.JSX.Element {
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
  const [lastSyncedAtIso, setLastSyncedAtIso] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revokeFailed, setRevokeFailed] = useState(false);

  const view = googleCalendarViewModel({
    status: sync.status,
    configured,
    vaultReady,
    appointmentsLoaded,
    lastResult: sync.lastResult,
    conflicts: sync.conflicts,
  });

  const run = (action: () => Promise<void>): void => {
    setBusy(true);
    void action()
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };

  return (
    <GoogleCalendarStatusView
      sync={sync}
      view={view}
      isHindi={isHindi}
      lastSyncedAtIso={lastSyncedAtIso}
      loadError={loadError}
      appointmentsError={appointmentsError}
      revokeFailed={revokeFailed}
      busy={busy}
      onConnect={() => run(async () => {
        setRevokeFailed(false);
        await startGoogleConnect(sync, (url) => {
          window.location.href = url;
        });
      })}
      onSyncNow={() => run(async () => {
        const result = await sync.syncNow();
        if (result.ok) setLastSyncedAtIso(new Date().toISOString());
      })}
      onDisconnect={() => run(async () => {
        const result = await sync.disconnect();
        setRevokeFailed(!result.revoke.ok);
        setLastSyncedAtIso(null);
      })}
    />
  );
}

// ---------------------------------------------------------------------------
// Vault loader: resolves the sealed vaults BEFORE the hook mounts, because
// `useGoogleCalendarSync` latches its vault on first render. Appointments
// come from the encrypted appointment vault (legacy migration included,
// mirroring PatientDashboard), and patches persist back through saveAll.
// ---------------------------------------------------------------------------

interface GoogleCalendarWiringProps {
  readonly config?: GoogleOAuthConfig;
  readonly appointmentVault?: AppointmentVault;
  readonly googleVault?: GoogleCalendarVault;
  readonly pendingAuthStore?: PendingAuthStore;
  /**
   * Session identity for the context guard (design §3.3.4). Defaults to the
   * device-local identity in the hook; Settings passes none until a real
   * app session exists, so a grant stamped for another subject stays
   * disconnected-and-revocable rather than syncing under the wrong person.
   */
  readonly connectionContext?: GoogleConnectionContext;
}

interface LoadedWiring {
  readonly googleVault: GoogleCalendarVault;
  readonly appointments: readonly ClinicAppointment[];
  readonly onAppointmentsChange: (next: readonly ClinicAppointment[]) => Promise<void>;
}

function useGoogleCalendarLoader(props: GoogleCalendarWiringProps): {
  readonly wiring: LoadedWiring | null;
  readonly appointmentsLoaded: boolean;
  readonly loadError: boolean;
} {
  const [googleVault, setGoogleVault] = useState<GoogleCalendarVault | undefined>(props.googleVault);
  const appointmentVaultRef = useRef<AppointmentVault | undefined>(props.appointmentVault);
  const [appointments, setAppointments] = useState<readonly ClinicAppointment[]>([]);
  const [appointmentsLoaded, setAppointmentsLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const current = propsRef.current;
        const appointmentVaultModule = await import("../appointments/vault");
        const openedGoogleVault = current.googleVault ?? (await openGoogleCalendarVault(
          undefined,
          current.connectionContext !== undefined ? { expectedContext: current.connectionContext } : {},
        ));
        const appointmentVault = current.appointmentVault ?? (await appointmentVaultModule.openAppointmentVault());
        appointmentVaultRef.current = appointmentVault;
        const storage = typeof window === "undefined" ? null : window.localStorage;
        // Settings is a live surface: strip the synthetic demo doctor name
        // before anything can be synced to Google Calendar.
        const list = (await appointmentVaultModule.migrateLegacyAppointments(storage, appointmentVault)).map(
          (appt) => sanitizeAppointmentForLive(appt),
        );
        if (!alive) return;
        setGoogleVault(openedGoogleVault);
        setAppointments(list);
        setAppointmentsLoaded(true);
      } catch {
        if (alive) setLoadError(true);
      }
    })();
    return () => {
      alive = false;
    };
    // Mount-only: vaults are opened once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onAppointmentsChange = useCallback(async (next: readonly ClinicAppointment[]): Promise<void> => {
    setAppointments(next);
    await appointmentVaultRef.current?.saveAll(next);
  }, []);

  return {
    wiring: googleVault === undefined ? null : { googleVault, appointments, onAppointmentsChange },
    appointmentsLoaded,
    loadError,
  };
}

function pendingStoreFor(props: Pick<GoogleCalendarWiringProps, "pendingAuthStore">): PendingAuthStore {
  return props.pendingAuthStore ?? browserPendingAuthStore();
}

function GoogleCalendarHookedControls({
  config: configProp,
  pendingAuthStore,
  connectionContext,
  vault,
  appointments,
  onAppointmentsChange,
  appointmentsLoaded,
  loadError,
}: {
  readonly config?: GoogleOAuthConfig;
  readonly pendingAuthStore?: PendingAuthStore;
  readonly connectionContext?: GoogleConnectionContext;
  readonly vault: GoogleCalendarVault;
  readonly appointments: readonly ClinicAppointment[];
  readonly onAppointmentsChange: (next: readonly ClinicAppointment[]) => Promise<void>;
  readonly appointmentsLoaded: boolean;
  readonly loadError: boolean;
}): React.JSX.Element {
  const config = configProp ?? defaultGoogleCalendarConfig();
  const pendingRef = useRef<PendingAuthStore | null>(null);
  pendingRef.current ??= pendingStoreFor({ pendingAuthStore });
  const sync = useGoogleCalendarSync({
    ...(config === undefined ? {} : { config }),
    ...(connectionContext !== undefined ? { connectionContext } : {}),
    vault,
    pendingAuthStore: pendingRef.current,
    appointments,
    onAppointmentsChange,
  });
  return (
    <GoogleCalendarControls
      sync={sync}
      configured={config !== undefined}
      vaultReady
      appointmentsLoaded={appointmentsLoaded}
      loadError={loadError}
      appointmentsError={!appointmentsLoaded && !loadError}
    />
  );
}

export interface GoogleCalendarSectionProps extends GoogleCalendarWiringProps {
  /** Test/host seam: render controls against a provided hook result instead of opening vaults. */
  readonly syncOverride?: UseGoogleCalendarSyncResult;
  /** When overriding, whether the (host-owned) appointment list is ready for sync. Default true. */
  readonly appointmentsLoadedOverride?: boolean;
}

export function GoogleCalendarSection(props: GoogleCalendarSectionProps): React.JSX.Element {
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
  const strings = stringsFor(isHindi);

  if (props.syncOverride !== undefined) {
    return (
      <GoogleCalendarControls
        sync={props.syncOverride}
        configured={props.config !== undefined}
        vaultReady
        appointmentsLoaded={props.appointmentsLoadedOverride ?? true}
        loadError={false}
        appointmentsError={false}
      />
    );
  }

  return <GoogleCalendarSectionLoader {...props} strings={strings} />;
}

function GoogleCalendarSectionLoader({
  strings,
  ...wiringProps
}: GoogleCalendarWiringProps & { readonly strings: Strings }): React.JSX.Element {
  const { wiring, appointmentsLoaded, loadError } = useGoogleCalendarLoader(wiringProps);

  if (wiring === null) {
    return (
      <section aria-labelledby="google-calendar-heading" className="grid gap-4 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <div className="flex items-center gap-2">
          <CalendarCheck size={20} weight="duotone" className="text-primary" aria-hidden="true" />
          <h2 id="google-calendar-heading" className="text-xl font-semibold">{strings.heading}</h2>
        </div>
        {loadError ? (
          <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">{strings.loadError}</p>
        ) : (
          <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{strings.loading}</p>
        )}
      </section>
    );
  }

  return (
    <GoogleCalendarHookedControls
      config={wiringProps.config}
      pendingAuthStore={wiringProps.pendingAuthStore}
      connectionContext={wiringProps.connectionContext}
      vault={wiring.googleVault}
      appointments={wiring.appointments}
      onAppointmentsChange={wiring.onAppointmentsChange}
      appointmentsLoaded={appointmentsLoaded}
      loadError={loadError}
    />
  );
}

// ---------------------------------------------------------------------------
// OAuth callback screen (mounted at GOOGLE_CALENDAR_CALLBACK_PATH)
// ---------------------------------------------------------------------------

export interface GoogleCalendarCallbackScreenProps extends GoogleCalendarWiringProps {
  readonly navigate: (path: string) => void;
  /** Full callback href; defaults to the current location. */
  readonly href?: string;
  /** Test/host seam: complete against a provided hook result. */
  readonly syncOverride?: UseGoogleCalendarSyncResult;
}

function GoogleCalendarCallbackRunner({
  sync,
  href,
  navigate,
}: {
  readonly sync: UseGoogleCalendarSyncResult;
  readonly href: string;
  readonly navigate: (path: string) => void;
}): React.JSX.Element {
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
  const strings = stringsFor(isHindi);
  const [outcome, setOutcome] = useState<"pending" | "done" | "failed">("pending");
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const syncRef = useRef(sync);
  syncRef.current = sync;

  useEffect(() => {
    let alive = true;
    void completeGoogleCalendarCallbackOnce(syncRef.current, href, () => navigateRef.current(routePath("settings")))
      .then((ok) => {
        if (alive) setOutcome(ok ? "done" : "failed");
      })
      .catch(() => {
        if (alive) setOutcome("failed");
      });
    return () => {
      alive = false;
    };
    // Mount-only: the once-guard in completeGoogleCalendarCallbackOnce also
    // absorbs StrictMode double effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [href]);

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-6">
      <h1 className="text-3xl font-semibold">{strings.heading}</h1>
      {outcome === "pending" ? (
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{strings.callbackPending}</p>
      ) : outcome === "done" ? (
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{strings.callbackDone}</p>
      ) : (
        <>
          <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">{strings.callbackFailed}</p>
          <Link href={routePath("settings")} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
            {strings.backToSettings}
          </Link>
        </>
      )}
    </main>
  );
}

function GoogleCalendarCallbackHooked({
  config: configProp,
  pendingAuthStore,
  connectionContext,
  vault,
  appointments,
  onAppointmentsChange,
  href,
  navigate,
}: {
  readonly config?: GoogleOAuthConfig;
  readonly pendingAuthStore?: PendingAuthStore;
  readonly connectionContext?: GoogleConnectionContext;
  readonly vault: GoogleCalendarVault;
  readonly appointments: readonly ClinicAppointment[];
  readonly onAppointmentsChange: (next: readonly ClinicAppointment[]) => Promise<void>;
  readonly href: string;
  readonly navigate: (path: string) => void;
}): React.JSX.Element {
  const config = configProp ?? defaultGoogleCalendarConfig();
  const pendingRef = useRef<PendingAuthStore | null>(null);
  pendingRef.current ??= pendingStoreFor({ pendingAuthStore });
  const sync = useGoogleCalendarSync({
    ...(config === undefined ? {} : { config }),
    ...(connectionContext !== undefined ? { connectionContext } : {}),
    vault,
    pendingAuthStore: pendingRef.current,
    appointments,
    onAppointmentsChange,
  });
  return <GoogleCalendarCallbackRunner sync={sync} href={href} navigate={navigate} />;
}

export function GoogleCalendarCallbackScreen(props: GoogleCalendarCallbackScreenProps): React.JSX.Element {
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
  const strings = stringsFor(isHindi);
  const href = props.href ?? (typeof window === "undefined" ? "" : window.location.href);

  if (props.syncOverride !== undefined) {
    return <GoogleCalendarCallbackRunner sync={props.syncOverride} href={href} navigate={props.navigate} />;
  }

  return <GoogleCalendarCallbackLoader {...props} href={href} strings={strings} />;
}

function GoogleCalendarCallbackLoader({
  navigate,
  href,
  strings,
  ...wiringProps
}: Omit<GoogleCalendarCallbackScreenProps, "syncOverride" | "href"> & { readonly href: string; readonly strings: Strings }): React.JSX.Element {
  const { wiring, loadError } = useGoogleCalendarLoader(wiringProps);

  if (wiring === null) {
    return (
      <main className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-6">
        <h1 className="text-3xl font-semibold">{strings.heading}</h1>
        {loadError ? (
          <>
            <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">{strings.loadError}</p>
            <Link href={routePath("settings")} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
              {strings.backToSettings}
            </Link>
          </>
        ) : (
          <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{strings.callbackPending}</p>
        )}
      </main>
    );
  }

  return (
    <GoogleCalendarCallbackHooked
      config={wiringProps.config}
      pendingAuthStore={wiringProps.pendingAuthStore}
      connectionContext={wiringProps.connectionContext}
      vault={wiring.googleVault}
      appointments={wiring.appointments}
      onAppointmentsChange={wiring.onAppointmentsChange}
      href={href}
      navigate={navigate}
    />
  );
}
