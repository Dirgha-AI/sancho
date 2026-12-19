import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AuthSessionBanner, SessionBanner } from "./SessionBanner";
import {
  deriveSessionView,
  isSessionExpired,
  loadAuthSession,
  parseAuthConfig,
  parseSessionInfo,
  type AuthConfig,
  type SessionInfo,
} from "./session";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const CONFIG: AuthConfig = {
  demoMode: false,
  loginEnabled: true,
  mfaRequired: true,
  loginUrl: "/v1/auth/login",
  logoutUrl: "/v1/auth/logout",
  sessionUrl: "/v1/auth/session",
};
const SESSION: SessionInfo = {
  authenticated: true,
  subjectId: "clinician-1",
  organizationId: "org-a",
  roles: ["clinician"],
  expiresAtISO: "2026-12-19T12:30:00.000Z",
  mfa: true,
};

describe("auth session parsing and derivation", () => {
  it("parses config and session metadata and rejects malformed or token-bearing shapes", () => {
    expect(parseAuthConfig({ loginEnabled: true, mfaRequired: true, loginUrl: "/v1/auth/login" })).toMatchObject({
      loginEnabled: true,
      mfaRequired: true,
      logoutUrl: "/v1/auth/logout",
    });
    expect(parseAuthConfig({ loginEnabled: "yes" })).toBeNull();
    expect(parseAuthConfig(null)).toBeNull();
    expect(parseSessionInfo(SESSION)).toEqual(SESSION);
    expect(parseSessionInfo({ ...SESSION, authenticated: false })).toBeNull();
    expect(parseSessionInfo({ ...SESSION, expiresAtISO: "not-a-date" })).toBeNull();
    expect(parseSessionInfo({ ...SESSION, roles: [1] })).toBeNull();
  });

  it("derives unconfigured, anonymous, active, offline and expired views", () => {
    expect(deriveSessionView({ config: null, session: null, online: true, nowMs: NOW })).toEqual({ kind: "unconfigured" });
    expect(deriveSessionView({ config: { ...CONFIG, loginEnabled: false }, session: null, online: true, nowMs: NOW })).toEqual({
      kind: "unconfigured",
    });
    expect(deriveSessionView({ config: CONFIG, session: null, online: true, nowMs: NOW })).toEqual({
      kind: "anonymous",
      loginUrl: "/v1/auth/login",
    });
    expect(deriveSessionView({ config: CONFIG, session: null, online: false, nowMs: NOW })).toEqual({
      kind: "offline",
      loginUrl: "/v1/auth/login",
    });
    expect(deriveSessionView({ config: CONFIG, session: null, errorCode: "network", online: true, nowMs: NOW })).toEqual({
      kind: "offline",
      loginUrl: "/v1/auth/login",
    });
    expect(deriveSessionView({ config: CONFIG, session: SESSION, online: true, nowMs: NOW })).toMatchObject({
      kind: "active",
      offline: false,
      remainingMs: 30 * 60 * 1000,
    });
    expect(deriveSessionView({ config: CONFIG, session: SESSION, online: false, nowMs: NOW })).toMatchObject({
      kind: "active",
      offline: true,
    });
    expect(isSessionExpired(SESSION, NOW + 30 * 60 * 1000)).toBe(true);
    expect(deriveSessionView({ config: CONFIG, session: SESSION, online: false, nowMs: NOW + 31 * 60 * 1000 })).toEqual({
      kind: "expired",
      reason: "timeout",
      offline: true,
    });
    expect(deriveSessionView({ config: CONFIG, session: null, errorCode: "session_expired", online: true, nowMs: NOW })).toEqual({
      kind: "expired",
      reason: "timeout",
      offline: false,
    });
  });

  it("loads config + session through fetch without touching browser storage", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      if (String(input) === "/v1/auth/config") return new Response(JSON.stringify(CONFIG), { status: 200 });
      if (String(input) === "/v1/auth/session") return new Response(JSON.stringify(SESSION), { status: 200 });
      return new Response("nope", { status: 404 });
    }) as typeof fetch;
    await expect(loadAuthSession({ fetchImpl })).resolves.toEqual({ config: CONFIG, session: SESSION });
    expect(calls).toEqual(["/v1/auth/config", "/v1/auth/session"]);

    const expiredFetch = (async (input: RequestInfo | URL) => {
      if (String(input) === "/v1/auth/config") return new Response(JSON.stringify(CONFIG), { status: 200 });
      return new Response(JSON.stringify({ error: { code: "session_expired", message: "expired" } }), { status: 401 });
    }) as typeof fetch;
    await expect(loadAuthSession({ fetchImpl: expiredFetch })).resolves.toEqual({
      config: CONFIG,
      session: null,
      errorCode: "session_expired",
    });

    const offlineFetch = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    await expect(loadAuthSession({ fetchImpl: offlineFetch })).resolves.toEqual({
      config: null,
      session: null,
      errorCode: "network",
    });

    const demoCalls: string[] = [];
    const demoFetch = (async (input: RequestInfo | URL) => {
      demoCalls.push(String(input));
      return new Response(JSON.stringify({ ...CONFIG, demoMode: true, loginEnabled: false }), { status: 200 });
    }) as typeof fetch;
    await expect(loadAuthSession({ fetchImpl: demoFetch })).resolves.toMatchObject({
      config: { demoMode: true, loginEnabled: false },
      session: null,
    });
    expect(demoCalls).toEqual(["/v1/auth/config"]);

    const source = readFileSync(new URL("./session.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/\blocalStorage\s*[.[]/u);
    expect(source).not.toMatch(/\bsessionStorage\s*[.[]/u);
    expect(source).not.toMatch(/document\.cookie/u);
    expect(source).not.toMatch(/setItem\s*\(/u);
    expect(source).not.toMatch(/access_token|refresh_token|id_token/u);
  });
});

describe("SessionBanner expiry and offline UX", () => {
  it("renders nothing when unconfigured or on first SSR paint", () => {
    expect(renderToStaticMarkup(<SessionBanner view={{ kind: "unconfigured" }} />)).toBe("");
    expect(renderToStaticMarkup(<AuthSessionBanner />)).toBe("");
  });

  it("renders accessible sign-in and active session states with 56px targets", () => {
    const anonymous = renderToStaticMarkup(<SessionBanner view={{ kind: "anonymous", loginUrl: "/v1/auth/login" }} />);
    expect(anonymous).toContain('role="status"');
    expect(anonymous).toContain("Sign in to connect to your clinic.");
    expect(anonymous).toContain('href="/v1/auth/login"');
    expect(anonymous).toContain("min-h-14");

    const active = renderToStaticMarkup(
      <SessionBanner view={{ kind: "active", session: SESSION, expiresAtMs: NOW + 1800_000, remainingMs: 1800_000, offline: false }} />,
    );
    expect(active).toContain("Signed in:");
    expect(active).toContain("clinician-1");
    expect(active).toContain("MFA on");
    expect(active).toContain("Sign out");

    const offlineActive = renderToStaticMarkup(
      <SessionBanner view={{ kind: "active", session: SESSION, expiresAtMs: NOW + 1800_000, remainingMs: 1800_000, offline: true }} />,
    );
    expect(offlineActive).toContain('data-state="offline-active"');
    expect(offlineActive).toContain("You are offline.");
    expect(offlineActive).toContain("saved work stays on this device");
  });

  it("shows an assertive expiry notice online and offline without claiming data loss", () => {
    const online = renderToStaticMarkup(<SessionBanner view={{ kind: "expired", reason: "timeout", offline: false }} />);
    expect(online).toContain('role="alert"');
    expect(online).toContain('aria-live="assertive"');
    expect(online).toContain('data-state="expired"');
    expect(online).toContain("Your session has expired. Sign in again to continue.");
    expect(online).toContain('href="/v1/auth/login"');
    expect(online).toContain("min-h-14");

    const offline = renderToStaticMarkup(<SessionBanner view={{ kind: "expired", reason: "timeout", offline: true }} />);
    expect(offline).toContain('data-state="offline-expired"');
    expect(offline).toContain("expired while offline");
    expect(offline).toContain("saved work stays on this device");
    expect(offline).toContain("Sign in again");
    expect(offline).not.toContain("data deleted");

    const hindi = renderToStaticMarkup(<SessionBanner view={{ kind: "expired", reason: "timeout", offline: true }} isHindi />);
    expect(hindi).toContain("सत्र समाप्त हो गया");
    expect(hindi).toContain("सेव किया काम इस डिवाइस पर सुरक्षित है");
  });
});
