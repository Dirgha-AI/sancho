import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GOOGLE_CALENDAR_CALLBACK_PATH,
  GoogleCalendarCallbackScreen,
  GoogleCalendarSection,
  GoogleCalendarStatusView,
  completeGoogleCalendarCallbackOnce,
  createSessionPendingAuthStore,
  googleCalendarConfigFromEnv,
  googleCalendarViewModel,
  hasGoogleCalendarCallbackParams,
  parseGoogleCalendarCallback,
  resetGoogleCalendarCallbackOnceGuard,
  startGoogleConnect,
  type GoogleCalendarViewInput,
} from "./GoogleCalendarSection";
import type {
  GoogleSyncResult,
  UseGoogleCalendarSyncResult,
} from "../appointments/googleCalendar";
import type { SyncPlan } from "../appointments/sync";
import type { ClinicAppointment } from "../appointments/store";
import { isGoogleCalendarEnabled } from "../appointments/googleCalendarFlag";
import { DYNAMIC_SCREENS } from "../ui/screens";

const CONFIG = { clientId: "google-client.apps.googleusercontent.com", redirectUri: "https://sancho.example/auth/google-callback" };
const CALLBACK_HREF = "https://sancho.example/auth/google-callback?code=auth-code-1&state=state-1";

const APPOINTMENT: ClinicAppointment = {
  id: "appt-1",
  dateISO: "2026-12-20",
  timeSlot: "11:00 AM",
  doctorName: "Dr. Meera Verma",
  locationEn: "Sitapur Primary Health Centre",
  locationHi: "सीतापुर प्राथमिक स्वास्थ्य केंद्र",
  mode: "clinic",
  status: "booked",
};

function mockSync(overrides: Partial<UseGoogleCalendarSyncResult> = {}): UseGoogleCalendarSyncResult {
  return {
    status: "disconnected",
    conflicts: [],
    lastResult: null,
    connect: async () => "https://accounts.google.com/o/oauth2/v2/auth?client_id=google-client.apps.googleusercontent.com",
    handleRedirect: async () => true,
    syncNow: async () => ({ ok: false, reason: "unauthenticated", status: 401, message: "not connected", completedOps: 0 }),
    disconnect: async () => ({ revoke: { ok: true, alreadyRevoked: false }, cleared: true }),
    ...overrides,
  };
}

function viewInput(overrides: Partial<GoogleCalendarViewInput> = {}): GoogleCalendarViewInput {
  return {
    status: "disconnected",
    configured: true,
    vaultReady: true,
    appointmentsLoaded: true,
    lastResult: null,
    conflicts: [],
    ...overrides,
  };
}

function okResult(planOverrides: Partial<SyncPlan> = {}): GoogleSyncResult {
  return {
    ok: true,
    plan: {
      create: [],
      update: [],
      deleteRemote: [],
      deleteDuplicateRemote: [],
      applyLocal: [],
      conflicts: [],
      unchangedIds: [],
      ...planOverrides,
    },
    state: { links: {} },
    patches: [],
  };
}

afterEach(() => {
  resetGoogleCalendarCallbackOnceGuard();
  vi.restoreAllMocks();
});

describe("googleCalendarConfigFromEnv", () => {
  const ENABLED = { VITE_GOOGLE_CALENDAR_ENABLED: "true" } as const;

  it("is dark unless the feature flag is exactly true (PR-6a), whatever the client id", () => {
    expect(isGoogleCalendarEnabled(undefined)).toBe(false);
    expect(isGoogleCalendarEnabled("")).toBe(false);
    expect(isGoogleCalendarEnabled("false")).toBe(false);
    expect(isGoogleCalendarEnabled("1")).toBe(false);
    expect(isGoogleCalendarEnabled(" TRUE ")).toBe(true);

    expect(googleCalendarConfigFromEnv({ VITE_GOOGLE_CALENDAR_CLIENT_ID: "cid" })).toBeUndefined();
    expect(
      googleCalendarConfigFromEnv({ VITE_GOOGLE_CALENDAR_ENABLED: "false", VITE_GOOGLE_CALENDAR_CLIENT_ID: "cid" }),
    ).toBeUndefined();
  });

  it("is unconfigured without a client id even when enabled (honest default)", () => {
    expect(googleCalendarConfigFromEnv({ ...ENABLED })).toBeUndefined();
    expect(googleCalendarConfigFromEnv({ ...ENABLED, VITE_GOOGLE_CALENDAR_CLIENT_ID: "  " })).toBeUndefined();
  });

  it("defaults the redirect URI to <origin>/auth/google-callback", () => {
    expect(
      googleCalendarConfigFromEnv({ ...ENABLED, VITE_GOOGLE_CALENDAR_CLIENT_ID: " cid " }, "https://sancho.example/"),
    ).toEqual({
      clientId: "cid",
      redirectUri: "https://sancho.example/auth/google-callback",
    });
  });

  it("honours an explicit redirect URI override and falls back to a path without an origin", () => {
    expect(
      googleCalendarConfigFromEnv(
        { ...ENABLED, VITE_GOOGLE_CALENDAR_CLIENT_ID: "cid", VITE_GOOGLE_CALENDAR_REDIRECT_URI: "https://other.example/cb" },
        "https://sancho.example",
      ),
    ).toEqual({ clientId: "cid", redirectUri: "https://other.example/cb" });
    expect(googleCalendarConfigFromEnv({ ...ENABLED, VITE_GOOGLE_CALENDAR_CLIENT_ID: "cid" })?.redirectUri).toBe(GOOGLE_CALENDAR_CALLBACK_PATH);
    expect(googleCalendarConfigFromEnv({ ...ENABLED, VITE_GOOGLE_CALENDAR_CLIENT_ID: "cid" }, "null")?.redirectUri).toBe(GOOGLE_CALENDAR_CALLBACK_PATH);
  });
});

describe("createSessionPendingAuthStore", () => {
  function fakeStorage(initial: Record<string, string> = {}) {
    const values = new Map(Object.entries(initial));
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    };
  }

  it("round-trips verifier + state through tab-scoped storage", () => {
    const storage = fakeStorage();
    const store = createSessionPendingAuthStore(storage);
    expect(store.load()).toBeNull();
    store.save({ codeVerifier: "verifier-1", state: "state-1" });
    expect(createSessionPendingAuthStore(storage).load()).toEqual({ codeVerifier: "verifier-1", state: "state-1" });
    store.clear();
    expect(store.load()).toBeNull();
  });

  it("reads garbage or partial payloads as no pending auth", () => {
    const garbage = fakeStorage({ "sancho.gcal.pending-auth.v1": "not json" });
    expect(createSessionPendingAuthStore(garbage).load()).toBeNull();
    const partial = fakeStorage({ "sancho.gcal.pending-auth.v1": JSON.stringify({ codeVerifier: "v" }) });
    expect(createSessionPendingAuthStore(partial).load()).toBeNull();
  });

  it("falls back to memory when storage is absent or throws", () => {
    const memory = createSessionPendingAuthStore(null);
    memory.save({ codeVerifier: "v1", state: "s1" });
    expect(memory.load()).toEqual({ codeVerifier: "v1", state: "s1" });

    const throwing = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
      removeItem: () => { throw new Error("denied"); },
    };
    const fallback = createSessionPendingAuthStore(throwing);
    fallback.save({ codeVerifier: "v2", state: "s2" });
    expect(fallback.load()).toEqual({ codeVerifier: "v2", state: "s2" });
  });
});

describe("callback param parsing", () => {
  it("parses code + state from a callback href", () => {
    expect(parseGoogleCalendarCallback(CALLBACK_HREF)).toEqual({ ok: true, code: "auth-code-1", state: "state-1" });
    expect(hasGoogleCalendarCallbackParams(CALLBACK_HREF)).toBe(true);
  });

  it("treats a provider error as callback params and a bare path as none", () => {
    expect(parseGoogleCalendarCallback("https://sancho.example/auth/google-callback?error=access_denied&state=s2")).toMatchObject({ ok: false, error: "access_denied" });
    expect(hasGoogleCalendarCallbackParams("https://sancho.example/auth/google-callback?error=access_denied&state=s2")).toBe(true);
    expect(hasGoogleCalendarCallbackParams(GOOGLE_CALENDAR_CALLBACK_PATH)).toBe(false);
  });
});

describe("startGoogleConnect", () => {
  it("passes the hook's authorization URL through to navigation", async () => {
    const assign = vi.fn();
    const url = await startGoogleConnect(mockSync(), assign);
    expect(url).toContain("accounts.google.com/o/oauth2/v2/auth");
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(url);
  });

  it("navigates nowhere when the hook returns no URL (not configured)", async () => {
    const assign = vi.fn();
    const url = await startGoogleConnect(mockSync({ connect: async () => null }), assign);
    expect(url).toBeNull();
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("completeGoogleCalendarCallbackOnce", () => {
  it("calls handleRedirect once with the full href and navigates on success, even when invoked twice", async () => {
    const handleRedirect = vi.fn(async (_href: string) => true);
    const navigate = vi.fn();
    const sync = mockSync({ handleRedirect });

    await expect(completeGoogleCalendarCallbackOnce(sync, CALLBACK_HREF, navigate)).resolves.toBe(true);
    await expect(completeGoogleCalendarCallbackOnce(sync, CALLBACK_HREF, navigate)).resolves.toBe(true);

    expect(handleRedirect).toHaveBeenCalledTimes(1);
    expect(handleRedirect).toHaveBeenCalledWith(CALLBACK_HREF);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("does not navigate when handleRedirect fails, and still forwards the full error href once", async () => {
    const handleRedirect = vi.fn(async (_href: string) => false);
    const navigate = vi.fn();
    const errorHref = "https://sancho.example/auth/google-callback?error=access_denied&state=state-1";

    await expect(completeGoogleCalendarCallbackOnce(mockSync({ handleRedirect }), errorHref, navigate)).resolves.toBe(false);
    expect(handleRedirect).toHaveBeenCalledTimes(1);
    expect(handleRedirect).toHaveBeenCalledWith(errorHref);
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("googleCalendarViewModel", () => {
  it("forces not_configured (and no Connect) when no client is configured, whatever the hook claims", () => {
    const view = googleCalendarViewModel(viewInput({ configured: false, status: "connected" }));
    expect(view.statusKind).toBe("not_configured");
    expect(view.canConnect).toBe(false);
    expect(view.canSync).toBe(false);
    expect(view.canDisconnect).toBe(false);
  });

  it("enables Connect only when configured, vault-ready, and disconnected/error", () => {
    expect(googleCalendarViewModel(viewInput()).canConnect).toBe(true);
    expect(googleCalendarViewModel(viewInput({ vaultReady: false })).canConnect).toBe(false);
    expect(googleCalendarViewModel(viewInput({ status: "error" })).canConnect).toBe(true);
    expect(googleCalendarViewModel(viewInput({ status: "connected" })).canConnect).toBe(false);
  });

  it("enables Sync now only when connected with appointments loaded, and Disconnect when connected/error", () => {
    expect(googleCalendarViewModel(viewInput({ status: "connected" })).canSync).toBe(true);
    expect(googleCalendarViewModel(viewInput({ status: "connected", appointmentsLoaded: false })).canSync).toBe(false);
    expect(googleCalendarViewModel(viewInput({ status: "connected" })).canDisconnect).toBe(true);
    expect(googleCalendarViewModel(viewInput({ status: "error" })).canDisconnect).toBe(true);
    expect(googleCalendarViewModel(viewInput({ status: "disconnected" })).canDisconnect).toBe(false);
  });

  it("marks connecting/syncing busy and surfaces typed failure reasons", () => {
    const syncing = googleCalendarViewModel(viewInput({ status: "syncing" }));
    expect(syncing.busy).toBe(true);
    expect(syncing.canSync).toBe(false);

    const offline = googleCalendarViewModel(viewInput({
      status: "error",
      lastResult: { ok: false, reason: "network_error", status: 0, message: "offline", completedOps: 0 },
    }));
    expect(offline.noticeReason).toBe("network_error");
    expect(offline.lastSyncOk).toBe(false);
  });

  it("counts pushes from a successful result", () => {
    const view = googleCalendarViewModel(viewInput({
      status: "connected",
      lastResult: okResult({ create: [{} as never, {} as never], deleteRemote: [{ id: "a", googleEventId: "g" }] }),
    }));
    expect(view.lastSyncOk).toBe(true);
    expect(view.lastSyncCompletedOps).toBe(3);
  });

  it("normalizes conflicts to render rows with a title fallback", () => {
    const view = googleCalendarViewModel(viewInput({
      status: "connected",
      conflicts: [
        { appointment: APPOINTMENT, googleEventId: "g1", winner: "local", localUpdatedAt: "2026-12-20T10:00:00.000Z", remoteUpdatedAt: "2026-12-20T09:00:00.000Z" },
        { appointment: undefined, googleEventId: "g2", winner: "remote", localUpdatedAt: "2026-12-20T10:00:00.000Z", remoteUpdatedAt: "2026-12-20T11:00:00.000Z" },
      ],
    }));
    expect(view.conflictRows).toHaveLength(2);
    expect(view.conflictRows[0]).toMatchObject({ key: "g1", winner: "local", title: "Dr. Meera Verma · 2026-12-20 11:00 AM" });
    expect(view.conflictRows[1]).toMatchObject({ key: "g2", winner: "remote", title: "An appointment" });
  });
});

describe("GoogleCalendarSection rendering", () => {
  it("shows the honest not-configured note and no enabled Connect when unconfigured", () => {
    const markup = renderToStaticMarkup(
      <GoogleCalendarSection syncOverride={mockSync({ status: "not_configured" })} />,
    );
    expect(markup).toContain("Google Calendar");
    expect(markup).toContain("Not set up");
    expect(markup).toContain("not set up yet");
    expect(markup).toContain("Connect Google Calendar");
    const connectIndex = markup.indexOf("Connect Google Calendar");
    const buttonStart = markup.lastIndexOf("<button", connectIndex);
    expect(buttonStart).toBeGreaterThan(-1);
    expect(markup.slice(buttonStart, connectIndex)).toContain("disabled");
  });

  it("shows Connected status when the hook is connected", () => {
    const markup = renderToStaticMarkup(
      <GoogleCalendarSection config={CONFIG} syncOverride={mockSync({ status: "connected" })} />,
    );
    expect(markup).toContain("Connected");
    expect(markup).not.toContain("not set up yet");
  });

  it("renders the conflict list from typed hook conflicts", () => {
    const markup = renderToStaticMarkup(
      <GoogleCalendarStatusView
        sync={mockSync({ status: "connected" })}
        view={googleCalendarViewModel(viewInput({
          status: "connected",
          conflicts: [
            { appointment: APPOINTMENT, googleEventId: "g1", winner: "local", localUpdatedAt: "2026-12-20T10:00:00.000Z", remoteUpdatedAt: "2026-12-20T09:00:00.000Z" },
            { appointment: undefined, googleEventId: "g2", winner: "remote", localUpdatedAt: "2026-12-20T10:00:00.000Z", remoteUpdatedAt: "2026-12-20T11:00:00.000Z" },
          ],
        }))}
        isHindi={false}
        lastSyncedAtIso="2026-12-20T10:05:00.000Z"
        loadError={false}
        appointmentsError={false}
        busy={false}
        onConnect={() => undefined}
        onSyncNow={() => undefined}
        onDisconnect={() => undefined}
      />,
    );
    expect(markup).toContain("Sync conflicts need a look");
    expect(markup).toContain("Dr. Meera Verma · 2026-12-20 11:00 AM");
    expect(markup).toContain("Kept yours");
    expect(markup).toContain("Kept Google&#x27;s");
    expect(markup).toContain("Last synced");
  });

  it("renders the offline notice from a network_error result", () => {
    const markup = renderToStaticMarkup(
      <GoogleCalendarStatusView
        sync={mockSync({ status: "error" })}
        view={googleCalendarViewModel(viewInput({
          status: "error",
          lastResult: { ok: false, reason: "network_error", status: 0, message: "offline", completedOps: 0 },
        }))}
        isHindi={false}
        lastSyncedAtIso={null}
        loadError={false}
        appointmentsError={false}
        busy={false}
        onConnect={() => undefined}
        onSyncNow={() => undefined}
        onDisconnect={() => undefined}
      />,
    );
    expect(markup).toContain("You seem to be offline");
    expect(markup).toContain("Something went wrong");
  });

  it("surfaces the Google Account fallback when a disconnect could not revoke at Google", () => {
    const markup = renderToStaticMarkup(
      <GoogleCalendarStatusView
        sync={mockSync({ status: "disconnected" })}
        view={googleCalendarViewModel(viewInput({ status: "disconnected" }))}
        isHindi={false}
        lastSyncedAtIso={null}
        loadError={false}
        appointmentsError={false}
        revokeFailed
        busy={false}
        onConnect={() => undefined}
        onSyncNow={() => undefined}
        onDisconnect={() => undefined}
      />,
    );
    expect(markup).toContain("remove Sancho&#x27;s access in your Google Account permissions");
  });
});

describe("GoogleCalendarCallbackScreen", () => {
  it("renders its pending state without a store (effects run only in the browser)", () => {
    const markup = renderToStaticMarkup(
      <GoogleCalendarCallbackScreen navigate={() => undefined} href={CALLBACK_HREF} syncOverride={mockSync()} />,
    );
    expect(markup).toContain("Finishing Google sign-in");
    expect(markup).toContain("Google Calendar");
  });
});

describe("callback route registration", () => {
  it("matches the Google callback path in DYNAMIC_SCREENS", () => {
    const screen = DYNAMIC_SCREENS.find((candidate) => candidate.match(GOOGLE_CALENDAR_CALLBACK_PATH));
    expect(screen).toBeDefined();
    expect(screen?.match("/settings")).toBe(false);
  });
});
