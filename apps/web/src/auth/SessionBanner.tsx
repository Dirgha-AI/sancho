import { useEffect, useRef, useState } from "react";
import { useStrings } from "../i18n/useStrings";
import { cn } from "@/ui/utils";
import {
  deriveSessionView,
  loadAuthSession,
  signOut,
  type AuthConfig,
  type SessionErrorCode,
  type SessionInfo,
  type SessionView,
} from "./session";

const REFRESH_INTERVAL_MS = 30_000;

function formatClock(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}

export interface SessionBannerProps {
  readonly view: SessionView;
  readonly isHindi?: boolean;
  readonly onSignOut?: () => void;
}

/**
 * Session status and expiry UX (live deployments). Announcements use
 * role="status"/aria-live for offline state and role="alert" for expiry;
 * sign-in targets are >= 56px tall with visible focus rings. Expiry never
 * clears local data; the wording says saved work stays on the device.
 */
export function SessionBanner({ view, isHindi = false, onSignOut }: SessionBannerProps): React.JSX.Element | null {
  if (view.kind === "loading" || view.kind === "unconfigured") return null;
  if (view.kind === "active") {
    if (!view.offline) {
      return (
        <div
          role="status"
          aria-live="polite"
          data-testid="session-banner"
          data-state="active"
          className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-hairline bg-surface px-3 py-1.5 text-sm text-ink"
        >
          <span>
            {isHindi ? "साइन इन:" : "Signed in:"} {view.session.subjectId}
            {view.session.mfa ? (isHindi ? " · MFA चालू" : " · MFA on") : ""}
          </span>
          <span className="text-ink-muted">
            {isHindi ? "सत्र समाप्त" : "session ends"} {formatClock(view.expiresAtMs)}
          </span>
          <form
            method="post"
            action="/v1/auth/logout"
            onSubmit={(event) => {
              if (onSignOut === undefined) return;
              event.preventDefault();
              onSignOut();
            }}
          >
            <button
              type="submit"
              className="inline-flex min-h-14 items-center justify-center rounded-lg border border-hairline bg-canvas px-4 text-sm font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {isHindi ? "साइन आउट" : "Sign out"}
            </button>
          </form>
        </div>
      );
    }
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="session-banner"
        data-state="offline-active"
        className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-s-warning border-s-4 bg-warning/10 px-3 py-2 text-sm text-ink"
      >
        <span>
          {isHindi
            ? `आप ऑफ़लाइन हैं। सत्र ${formatClock(view.expiresAtMs)} तक सक्रिय है; सेव किया काम इस डिवाइस पर रहेगा।`
            : `You are offline. Your session stays active until ${formatClock(view.expiresAtMs)}; saved work stays on this device.`}
        </span>
      </div>
    );
  }
  if (view.kind === "expired") {
    const message = view.offline
      ? isHindi
        ? "ऑफ़लाइन रहते सत्र समाप्त हो गया। आपका सेव किया काम इस डिवाइस पर सुरक्षित है — ऑनलाइन आने पर फिर साइन इन करें।"
        : "Your session expired while offline. Your saved work stays on this device — sign in again when you are back online."
      : isHindi
        ? "आपका सत्र समाप्त हो गया है। जारी रखने के लिए फिर साइन इन करें।"
        : "Your session has expired. Sign in again to continue.";
    return (
      <div
        role="alert"
        aria-live="assertive"
        data-testid="session-banner"
        data-state={view.offline ? "offline-expired" : "expired"}
        className="flex shrink-0 flex-wrap items-center justify-center gap-3 border-b border-s-4 border-s-warning bg-warning/10 px-3 py-2 text-base text-ink"
      >
        <span className="min-w-0 wrap-anywhere">{message}</span>
        <a
          href="/v1/auth/login"
          className="inline-flex min-h-14 items-center justify-center rounded-lg bg-primary px-4 text-base font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {isHindi ? "फिर साइन इन करें" : "Sign in again"}
        </a>
      </div>
    );
  }
  if (view.kind === "offline") {
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="session-banner"
        data-state="offline"
        className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-s-4 border-s-warning bg-warning/10 px-3 py-2 text-sm text-ink"
      >
        <span>
          {isHindi
            ? "आप ऑफ़लाइन हैं। ऑनलाइन आने पर साइन इन करें; सेव किया काम इस डिवाइस पर रहेगा।"
            : "You are offline. Sign in when you are back online; saved work stays on this device."}
        </span>
      </div>
    );
  }
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="session-banner"
      data-state="anonymous"
      className="flex shrink-0 flex-wrap items-center justify-center gap-3 border-b border-hairline bg-surface px-3 py-2 text-sm text-ink"
    >
      <span>{isHindi ? "क्लिनिक से जुड़ने के लिए साइन इन करें।" : "Sign in to connect to your clinic."}</span>
      <a
        href={view.loginUrl}
        className={cn(
          "inline-flex min-h-14 items-center justify-center rounded-lg bg-primary px-4 text-base font-medium text-primary-foreground",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        {isHindi ? "साइन इन करें" : "Sign in"}
      </a>
    </div>
  );
}

/** Live auth banner mounted in AppShell. In demo/unconfigured builds it renders nothing. */
export function AuthSessionBanner(): React.JSX.Element | null {
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [errorCode, setErrorCode] = useState<SessionErrorCode | undefined>(undefined);
  const [online, setOnline] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const configRef = useRef<AuthConfig | null>(null);

  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      const loaded = await loadAuthSession();
      if (!alive) return;
      setConfig(loaded.config);
      configRef.current = loaded.config;
      if (loaded.session !== null) setSession(loaded.session);
      setErrorCode(loaded.errorCode);
      setNowMs(Date.now());
    };
    void refresh();
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
      if (navigator.onLine === false) setOnline(false);
    }, REFRESH_INTERVAL_MS);
    const onOnline = () => {
      setOnline(true);
      void refresh();
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  const view = deriveSessionView({ config, session, errorCode, online, nowMs });
  const logoutUrl = configRef.current?.logoutUrl ?? "/v1/auth/logout";
  return (
    <SessionBanner
      view={view}
      isHindi={isHindi}
      onSignOut={() => {
        void signOut({ logoutUrl }).finally(() => {
          setSession(null);
          setErrorCode("unauthenticated");
          window.location.reload();
        });
      }}
    />
  );
}
