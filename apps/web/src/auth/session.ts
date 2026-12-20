/**
 * Browser auth/session state (live deployments). Security invariants:
 * - no token, code, verifier, client secret or session handle is ever written
 *   to localStorage/sessionStorage (the session is an HttpOnly cookie set by
 *   the API callback; this module only reads metadata from /v1/auth/session);
 * - offline sessions remain usable for local capture until the known expiry
 *   time, then show an expiry notice without clearing saved local data;
 * - URL parameters never carry a role or session.
 */
export interface AuthConfig {
  readonly demoMode: boolean;
  readonly loginEnabled: boolean;
  readonly mfaRequired: boolean;
  readonly loginUrl: string | null;
  readonly logoutUrl: string;
  readonly sessionUrl: string;
}

export interface SessionInfo {
  readonly authenticated: true;
  readonly subjectId: string;
  readonly organizationId: string;
  readonly roles: readonly string[];
  readonly expiresAtISO: string;
  readonly mfa: boolean;
}

export type SessionErrorCode = "unauthenticated" | "session_expired" | "network";

export type SessionView =
  | { readonly kind: "loading" }
  | { readonly kind: "unconfigured" }
  | { readonly kind: "anonymous"; readonly loginUrl: string }
  | { readonly kind: "offline"; readonly loginUrl: string }
  | {
      readonly kind: "active";
      readonly session: SessionInfo;
      readonly expiresAtMs: number;
      readonly remainingMs: number;
      readonly offline: boolean;
    }
  | { readonly kind: "expired"; readonly reason: "timeout"; readonly offline: boolean };

const DEFAULT_LOGIN_URL = "/v1/auth/login";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseAuthConfig(value: unknown): AuthConfig | null {
  if (!isRecord(value)) return null;
  if (typeof value.loginEnabled !== "boolean") return null;
  return {
    demoMode: value.demoMode === true,
    loginEnabled: value.loginEnabled,
    mfaRequired: value.mfaRequired === true,
    loginUrl: typeof value.loginUrl === "string" && value.loginUrl.length > 0 ? value.loginUrl : null,
    logoutUrl: typeof value.logoutUrl === "string" && value.logoutUrl.length > 0 ? value.logoutUrl : "/v1/auth/logout",
    sessionUrl: typeof value.sessionUrl === "string" && value.sessionUrl.length > 0 ? value.sessionUrl : "/v1/auth/session",
  };
}

export function parseSessionInfo(value: unknown): SessionInfo | null {
  if (!isRecord(value)) return null;
  if (value.authenticated !== true) return null;
  if (typeof value.subjectId !== "string" || value.subjectId.length === 0) return null;
  if (typeof value.organizationId !== "string" || value.organizationId.length === 0) return null;
  if (!Array.isArray(value.roles) || value.roles.some((role) => typeof role !== "string")) return null;
  if (typeof value.expiresAtISO !== "string" || !Number.isFinite(Date.parse(value.expiresAtISO))) return null;
  return {
    authenticated: true,
    subjectId: value.subjectId,
    organizationId: value.organizationId,
    roles: value.roles as string[],
    expiresAtISO: value.expiresAtISO,
    mfa: value.mfa === true,
  };
}

export function isSessionExpired(session: SessionInfo, nowMs: number): boolean {
  return nowMs >= Date.parse(session.expiresAtISO);
}

export function deriveSessionView(input: {
  readonly config: AuthConfig | null;
  readonly session: SessionInfo | null;
  readonly errorCode?: SessionErrorCode;
  readonly online: boolean;
  readonly nowMs: number;
}): SessionView {
  const { config, session, errorCode, online, nowMs } = input;
  if (config === null || !config.loginEnabled) return { kind: "unconfigured" };
  const loginUrl = config.loginUrl ?? DEFAULT_LOGIN_URL;
  if (session !== null) {
    const expiresAtMs = Date.parse(session.expiresAtISO);
    if (isSessionExpired(session, nowMs)) {
      return { kind: "expired", reason: "timeout", offline: !online };
    }
    return {
      kind: "active",
      session,
      expiresAtMs,
      remainingMs: Math.max(0, expiresAtMs - nowMs),
      offline: !online,
    };
  }
  if (errorCode === "session_expired") return { kind: "expired", reason: "timeout", offline: !online };
  if (errorCode === "network" || !online) return { kind: "offline", loginUrl };
  return { kind: "anonymous", loginUrl };
}

export interface LoadedAuth {
  readonly config: AuthConfig | null;
  readonly session: SessionInfo | null;
  readonly errorCode?: SessionErrorCode;
}

async function errorCodeFrom(response: Response): Promise<SessionErrorCode> {
  try {
    const body = (await response.json()) as unknown;
    if (isRecord(body) && isRecord(body.error)) {
      if (body.error.code === "session_expired") return "session_expired";
    }
  } catch {
    // Fall through to the generic unauthenticated code.
  }
  return "unauthenticated";
}

/** Loads auth config + session metadata. Never writes to any browser storage. */
export async function loadAuthSession(
  options: { readonly fetchImpl?: typeof fetch } = {},
): Promise<LoadedAuth> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let config: AuthConfig | null;
  try {
    const response = await fetchImpl("/v1/auth/config", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return { config: null, session: null, errorCode: "network" };
    config = parseAuthConfig(await response.json());
  } catch {
    return { config: null, session: null, errorCode: "network" };
  }
  if (config === null || !config.loginEnabled) return { config, session: null };
  try {
    const response = await fetchImpl(config.sessionUrl, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (response.ok) {
      const session = parseSessionInfo(await response.json());
      return session === null
        ? { config, session: null, errorCode: "unauthenticated" }
        : { config, session };
    }
    return { config, session: null, errorCode: await errorCodeFrom(response) };
  } catch {
    return { config, session: null, errorCode: "network" };
  }
}

export async function signOut(options: { readonly fetchImpl?: typeof fetch; readonly logoutUrl?: string } = {}): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  await fetchImpl(options.logoutUrl ?? "/v1/auth/logout", {
    method: "POST",
    credentials: "same-origin",
  });
}
