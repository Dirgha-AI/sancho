import { useEffect, useRef, useState } from "react";
import type { AppointmentRecordV1 } from "./api";
import type { ClinicAppointment } from "./store";
import {
  appointmentToGoogleEvent,
  applySyncPatchToClinicAppointments,
  clinicAppointmentToGoogleEvent,
  clinicAppointmentToSyncRecord,
  EMPTY_SYNC_STATE,
  googleEventAppointmentId,
  planSync,
  type GoogleCalendarEventResource,
  type GoogleConnectionContext,
  type SyncConflict,
  type SyncLocalPatch,
  type SyncPlan,
  type SyncState,
} from "./sync";
import { createDataKey, open, seal } from "@/store/crypto";
import { SanchoDb } from "@/store/db";

/**
 * Opt-in two-way Google Calendar sync (PR-6a, dark behind
 * `VITE_GOOGLE_CALENDAR_ENABLED`): OAuth2 authorization-code
 * + PKCE client, Calendar API client, encrypted token/sync-state vault, the
 * effectful sync runner over the pure engine in `./sync`, and a small
 * `useGoogleCalendarSync` hook. Settings wiring lives in
 * `settings/GoogleCalendarSection.tsx` and only mounts when the feature
 * flag is on; `.ics` export (`./ics`) stays the zero-auth fallback.
 *
 * PR-6a deltas over the original port: revocation at Google before any
 * local clear (disconnect + delete-all), single-flight refresh with
 * terminal `invalid_grant` clearing, granted-scope + Bearer validation,
 * pending-auth cleared on any callback attempt, and a tenant/subject
 * context stamped into the sealed payloads (mismatch ⇒ disconnected,
 * zero Google calls, Disconnect still revokes the stored grant).
 *
 * WIRING STEPS (Settings owner notes; no Settings edit in this module):
 * 1. Provision a Google OAuth client (human-gated — no client id ships in
 *    this repo): a Web/Desktop client whose authorized redirect URI is the
 *    app's OAuth callback route, consent screen requesting the
 *    `calendar.events` scope only. Inject `{ clientId, redirectUri }` as
 *    `GoogleOAuthConfig` from app config at runtime; never hard-code a secret
 *    (a browser PKCE client has no secret to protect — PKCE is the control).
 * 2. In the Settings toggle component, call the hook with the vault list:
 *      const sync = useGoogleCalendarSync({
 *        config, vault, appointments,
 *        onAppointmentsChange: (next) => appointmentVault.saveAll(next),
 *      });
 *    Toggle ON -> `const url = await sync.connect(); location.href = url;`
 *    Toggle OFF -> `await sync.disconnect();` (grant revoked at Google,
 *    then local tokens/state cleared; remote events are NOT deleted).
 *    Render `sync.status` / `sync.conflicts`.
 * 3. On the OAuth callback route, call `await sync.handleRedirect(location.href)`
 *    once, then navigate back to Settings. The PKCE verifier + state must
 *    survive the full-page redirect: pass a `pendingAuthStore` backed by
 *    tab-scoped storage for those two short-lived values ONLY (never tokens).
 * 4. Persist tokens encrypted: pass `await openGoogleCalendarVault()` as
 *    `vault`. Without it the hook falls back to in-memory tokens (session
 *    only). Tokens are never written to plaintext Web Storage.
 * 5. "Sync now" button -> `await sync.syncNow()`. Patches are applied to the
 *    vault list and handed to `onAppointmentsChange`; conflicts surface as
 *    `sync.conflicts` for an explicit user choice in a later UI pass.
 *
 * Token storage seam: `store/local.ts` exposes no generic sealed-collection
 * API, but `appointments/vault.ts` shows the sanctioned pattern — a reserved
 * row id in the generic `audit` EnvRow table, sealed with the shared `dek`
 * via `seal`/`open`. `createGoogleCalendarVault` follows it exactly for the
 * token row (`gcal:tokens-v1`) and the sync-state row (`gcal:syncstate-v1`),
 * so `deleteEverything()` purge covers them too. No schema change needed.
 */

// ---------------------------------------------------------------------------
// Errors and constants
// ---------------------------------------------------------------------------

export class GoogleCalendarError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "GoogleCalendarError";
    this.status = status;
    this.code = code;
  }
}

export const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";
export const GOOGLE_CALENDAR_EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events";
export const GOOGLE_TOKEN_VAULT_ROW_ID = "gcal:tokens-v1";
export const GOOGLE_SYNC_STATE_VAULT_ROW_ID = "gcal:syncstate-v1";
export const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
const TOKEN_EXPIRY_SKEW_MS = 30_000;

/** Default device-local identity until a real app session supplies one. */
export const LOCAL_GOOGLE_CONTEXT: GoogleConnectionContext = {
  tenantId: "local",
  subjectId: "local-patient",
  calendarId: "primary",
};

/** Context stamped into sealed token payloads (design §3.3.4). */
export interface GoogleTokenContext extends GoogleConnectionContext {
  readonly grantedScopes: readonly string[];
  readonly connectedAt: string;
}

export function parseGrantedScopes(scope: string | undefined): readonly string[] {
  if (scope === undefined) return [];
  return scope.split(/\s+/).filter((entry) => entry.length > 0);
}

/**
 * Granted-scope validation (design §3.3.3, least-privilege tightening):
 * when Google returns a `scope` string, every granted scope must be one
 * Sancho requested (by default exactly `calendar.events`). A superset is
 * refused (`scope_mismatch`), never silently retained, so a broader prior
 * grant cannot widen this token. An absent scope passes (Google omits it
 * on some refresh responses); a present-but-wrong or empty scope is a hard
 * rejection.
 */
export function validateGrantedScopes(
  scope: string | undefined,
  requestedScopes: readonly string[] = [GOOGLE_CALENDAR_EVENTS_SCOPE],
): void {
  if (scope === undefined) return;
  const granted = parseGrantedScopes(scope);
  const requested = new Set(requestedScopes);
  if (granted.length === 0 || granted.some((entry) => !requested.has(entry))) {
    throw new GoogleCalendarError(
      "Google granted a scope Sancho did not request; refusing the token",
      400,
      "scope_mismatch",
    );
  }
}

export function contextMatches(
  stored: GoogleConnectionContext | undefined,
  expected: GoogleConnectionContext,
): boolean {
  return (
    stored !== undefined &&
    stored.tenantId === expected.tenantId &&
    stored.subjectId === expected.subjectId &&
    stored.calendarId === expected.calendarId
  );
}

// ---------------------------------------------------------------------------
// PKCE + authorization URL
// ---------------------------------------------------------------------------

export interface GoogleOAuthConfig {
  readonly clientId: string;
  readonly redirectUri: string;
  /** Defaults to the single `calendar.events` scope. */
  readonly scopes?: readonly string[];
  /** Defaults to `offline` so a refresh token is issued (needed for background sync). */
  readonly accessType?: "online" | "offline";
}

export interface PkcePair {
  readonly codeVerifier: string;
  readonly codeChallenge: string;
}

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** base64url without padding (RFC 4648 §5), browser-safe (no Buffer/btoa dependency). */
export function base64UrlEncode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += BASE64URL_ALPHABET[a >> 2];
    out += BASE64URL_ALPHABET[((a & 3) << 4) | (b !== undefined ? b >> 4 : 0)];
    if (b !== undefined) out += BASE64URL_ALPHABET[((b & 15) << 2) | (c !== undefined ? c >> 6 : 0)];
    if (c !== undefined) out += BASE64URL_ALPHABET[c & 63];
  }
  return out;
}

function subtleOf(explicit?: SubtleCrypto): SubtleCrypto {
  const subtle = explicit ?? globalThis.crypto?.subtle;
  if (!subtle) throw new GoogleCalendarError("WebCrypto subtle is unavailable for PKCE", 0, "crypto_unavailable");
  return subtle;
}

export async function sha256Base64Url(text: string, subtle?: SubtleCrypto): Promise<string> {
  const digest = await subtleOf(subtle).digest("SHA-256", new TextEncoder().encode(text));
  return base64UrlEncode(new Uint8Array(digest));
}

export interface CreatePkcePairOptions {
  readonly randomBytes?: (length: number) => Uint8Array;
  readonly subtle?: SubtleCrypto;
}

/** 43-char verifier (32 random bytes) + S256 challenge. RFC 7636. */
export async function createPkcePair(options: CreatePkcePairOptions = {}): Promise<PkcePair> {
  const randomBytes = options.randomBytes ?? ((n) => globalThis.crypto.getRandomValues(new Uint8Array(n)));
  const codeVerifier = base64UrlEncode(randomBytes(32));
  return { codeVerifier, codeChallenge: await sha256Base64Url(codeVerifier, options.subtle) };
}

/** Random OAuth `state` value (CSRF binding between redirect and exchange). */
export function createOAuthState(randomBytes: (length: number) => Uint8Array = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))): string {
  return base64UrlEncode(randomBytes(32));
}

export function buildAuthorizationUrl(config: GoogleOAuthConfig, pkce: PkcePair, state: string): string {
  if (!config.clientId || !config.redirectUri) {
    throw new GoogleCalendarError("Google OAuth config requires clientId and redirectUri", 0, "not_configured");
  }
  const scopes = config.scopes && config.scopes.length > 0 ? config.scopes : [GOOGLE_CALENDAR_EVENTS_SCOPE];
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: scopes.join(" "),
    access_type: config.accessType ?? "offline",
    prompt: "consent",
    code_challenge: pkce.codeChallenge,
    code_challenge_method: "S256",
    state,
  });
  return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
}

export type OAuthRedirectParse =
  | { readonly ok: true; readonly code: string; readonly state: string }
  | { readonly ok: false; readonly error: string; readonly state?: string };

/** Parses the OAuth callback URL (absolute or path-relative). */
export function parseOAuthRedirect(url: string): OAuthRedirectParse {
  let parsed: URL;
  try {
    parsed = new URL(url, "https://sancho.local");
  } catch {
    return { ok: false, error: "invalid_redirect" };
  }
  const state = parsed.searchParams.get("state") ?? undefined;
  const error = parsed.searchParams.get("error");
  if (error) return state !== undefined ? { ok: false, error, state } : { ok: false, error };
  const code = parsed.searchParams.get("code");
  if (!code) return state !== undefined ? { ok: false, error: "missing_code", state } : { ok: false, error: "missing_code" };
  return { ok: true, code, state: state ?? "" };
}

// ---------------------------------------------------------------------------
// Token exchange / refresh
// ---------------------------------------------------------------------------

export interface GoogleTokens {
  readonly accessToken: string;
  readonly refreshToken?: string;
  /** ISO expiry instant derived from `expires_in` at exchange time. */
  readonly expiresAt: string;
  readonly tokenType: string;
  readonly scope?: string;
  /**
   * Tenant/subject context this connection belongs to (design §3.3.4).
   * Stamped at callback time from the app session; preserved across
   * refreshes. Absent on pre-PR-6a rows, which the context guard treats as
   * disconnected (forced reconnect, no cross-context migration).
   */
  readonly context?: GoogleTokenContext;
}

export interface GoogleTokenDeps {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly tokenEndpoint?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function tokenRequestError(response: Response): Promise<GoogleCalendarError> {
  let code: string | undefined;
  try {
    const body: unknown = await response.clone().json();
    if (isRecord(body) && typeof body.error === "string") code = body.error;
  } catch {
    // Non-JSON error body: status alone is the signal.
  }
  return new GoogleCalendarError("Google token endpoint rejected the request", response.status, code);
}

function parseGoogleTokens(body: unknown, status: number, now: () => number, fallbackRefreshToken?: string): GoogleTokens {
  if (!isRecord(body) || typeof body.access_token !== "string" || body.access_token.length === 0) {
    throw new GoogleCalendarError("Google token response had an unexpected shape", status, "invalid_response");
  }
  // Design §3.3.3: only Bearer tokens are accepted, and a returned scope
  // must not exceed what Sancho requested (absent scope passes; see
  // validateGrantedScopes).
  if (typeof body.token_type === "string" && body.token_type.toLowerCase() !== "bearer") {
    throw new GoogleCalendarError("Google returned a non-Bearer token type; refusing the token", status, "invalid_token_type");
  }
  validateGrantedScopes(typeof body.scope === "string" ? body.scope : undefined);
  const expiresInSeconds = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600;
  const refreshToken =
    typeof body.refresh_token === "string" && body.refresh_token.length > 0 ? body.refresh_token : fallbackRefreshToken;
  return {
    accessToken: body.access_token,
    ...(refreshToken !== undefined ? { refreshToken } : {}),
    expiresAt: new Date(now() + expiresInSeconds * 1000).toISOString(),
    tokenType: typeof body.token_type === "string" ? body.token_type : "Bearer",
    ...(typeof body.scope === "string" ? { scope: body.scope } : {}),
  };
}

async function postTokenForm(
  deps: GoogleTokenDeps,
  form: Record<string, string>,
): Promise<unknown> {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const endpoint = deps.tokenEndpoint ?? GOOGLE_TOKEN_ENDPOINT;
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  } catch {
    throw new GoogleCalendarError("Google token request failed before reaching Google", 0, "network_error");
  }
  if (!response.ok) throw await tokenRequestError(response);
  try {
    return await response.json();
  } catch {
    throw new GoogleCalendarError("Google token response was not JSON", response.status, "invalid_response");
  }
}

/** Exchanges an authorization code (+ PKCE verifier) for tokens. Mockable via deps.fetch. */
export async function exchangeAuthorizationCode(
  deps: GoogleTokenDeps,
  config: GoogleOAuthConfig,
  input: { readonly code: string; readonly codeVerifier: string },
): Promise<GoogleTokens> {
  const body = await postTokenForm(deps, {
    grant_type: "authorization_code",
    code: input.code,
    code_verifier: input.codeVerifier,
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
  });
  return parseGoogleTokens(body, 200, deps.now ?? Date.now);
}

/** Refreshes an access token. Keeps the previous refresh token when Google omits a new one. */
export async function refreshAccessToken(
  deps: GoogleTokenDeps,
  config: GoogleOAuthConfig,
  refreshToken: string,
): Promise<GoogleTokens> {
  const body = await postTokenForm(deps, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: config.clientId,
  });
  return parseGoogleTokens(body, 200, deps.now ?? Date.now, refreshToken);
}

export function tokensExpired(tokens: GoogleTokens, nowMs: number = Date.now()): boolean {
  const expiry = Date.parse(tokens.expiresAt);
  return Number.isNaN(expiry) || expiry <= nowMs + TOKEN_EXPIRY_SKEW_MS;
}

// ---------------------------------------------------------------------------
// Revocation (design §3.3.1): revoke at Google BEFORE clearing local rows.
// ---------------------------------------------------------------------------

export type GoogleRevokeResult =
  | { readonly ok: true; readonly alreadyRevoked: boolean }
  | { readonly ok: false; readonly status: number; readonly code: string };

export interface GoogleRevokeDeps {
  readonly fetch?: typeof fetch;
  readonly revokeEndpoint?: string;
}

/**
 * Revokes one token at Google (`POST /revoke`, form field `token`). Google
 * revokes the paired access+refresh tokens together, so the refresh token
 * is preferred and the access token is the fallback. `invalid_token` is
 * treated as already-revoked success. Never throws and never includes the
 * token in the result — network/HTTP failures resolve as typed `{ok:false}`.
 */
export async function revokeGoogleToken(
  deps: GoogleRevokeDeps,
  token: string | undefined,
): Promise<GoogleRevokeResult> {
  if (token === undefined || token.length === 0) return { ok: true, alreadyRevoked: true };
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  let response: Response;
  try {
    response = await fetchImpl(deps.revokeEndpoint ?? GOOGLE_REVOKE_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    });
  } catch {
    return { ok: false, status: 0, code: "network_error" };
  }
  if (response.ok) return { ok: true, alreadyRevoked: false };
  let code: string | undefined;
  try {
    const body: unknown = await response.clone().json();
    if (isRecord(body) && typeof body.error === "string") code = body.error;
  } catch {
    // Non-JSON body: status alone is the signal.
  }
  if (code === "invalid_token") return { ok: true, alreadyRevoked: true };
  return { ok: false, status: response.status, code: code ?? "revoke_failed" };
}

/** Revokes the stored grant (refresh first, access-token fallback on failure). */
export async function revokeGoogleTokens(
  deps: GoogleRevokeDeps,
  tokens: GoogleTokens | null,
): Promise<GoogleRevokeResult> {
  if (tokens === null) return { ok: true, alreadyRevoked: true };
  const primary = await revokeGoogleToken(deps, tokens.refreshToken ?? tokens.accessToken);
  if (primary.ok || tokens.refreshToken === undefined) return primary;
  return revokeGoogleToken(deps, tokens.accessToken);
}

// ---------------------------------------------------------------------------
// Encrypted token + sync-state vault (vault.ts pattern; in-memory fallback)
// ---------------------------------------------------------------------------

export interface GoogleCalendarVault {
  /** Context-guarded load: null when the stored connection belongs to another tenant/subject/calendar. */
  loadTokens(): Promise<GoogleTokens | null>;
  /**
   * Raw stored tokens, bypassing the context guard. Revoke-only: disconnect
   * and delete-all use this so a mismatched connection can still be revoked
   * at Google before its rows are cleared. Never used for Calendar calls.
   */
  loadStoredTokens(): Promise<GoogleTokens | null>;
  saveTokens(tokens: GoogleTokens): Promise<void>;
  clearTokens(): Promise<void>;
  loadState(): Promise<SyncState>;
  saveState(state: SyncState): Promise<void>;
  clearAll(): Promise<void>;
}

export interface GoogleCalendarVaultOptions {
  /**
   * Session identity this vault instance serves. When set, `loadTokens` /
   * `loadState` return empty for rows stamped with any other context (and
   * for context-less pre-PR-6a rows) — the caller makes no Google calls and
   * offers Disconnect, which revokes via `loadStoredTokens`.
   */
  readonly expectedContext?: GoogleConnectionContext;
}

function sanitizeConnectionContext(value: unknown): GoogleConnectionContext | undefined {
  if (!isRecord(value)) return undefined;
  if (
    typeof value.tenantId === "string" && value.tenantId.length > 0 &&
    typeof value.subjectId === "string" && value.subjectId.length > 0 &&
    typeof value.calendarId === "string" && value.calendarId.length > 0
  ) {
    return { tenantId: value.tenantId, subjectId: value.subjectId, calendarId: value.calendarId };
  }
  return undefined;
}

function sanitizeTokenContext(value: unknown): GoogleTokenContext | undefined {
  const base = sanitizeConnectionContext(value);
  if (base === undefined || !isRecord(value)) return undefined;
  return {
    ...base,
    grantedScopes: Array.isArray(value.grantedScopes)
      ? value.grantedScopes.filter((entry): entry is string => typeof entry === "string")
      : [],
    connectedAt: typeof value.connectedAt === "string" ? value.connectedAt : "",
  };
}

function sanitizeGoogleTokens(value: unknown): GoogleTokens | null {
  if (!isGoogleTokens(value)) return null;
  const context = sanitizeTokenContext(value.context);
  return context === undefined ? value : { ...value, context };
}

function isGoogleTokens(value: unknown): value is GoogleTokens {
  return (
    isRecord(value) &&
    typeof value.accessToken === "string" &&
    value.accessToken.length > 0 &&
    typeof value.expiresAt === "string"
  );
}

function sanitizeSyncState(value: unknown): SyncState {
  if (!isRecord(value) || !isRecord(value.links)) return EMPTY_SYNC_STATE;
  const links: Record<string, SyncState["links"][string]> = {};
  for (const [id, rawLink] of Object.entries(value.links)) {
    if (
      isRecord(rawLink) &&
      typeof rawLink.googleEventId === "string" &&
      typeof rawLink.localUpdatedAt === "string" &&
      typeof rawLink.remoteUpdatedAt === "string"
    ) {
      links[id] = {
        googleEventId: rawLink.googleEventId,
        localUpdatedAt: rawLink.localUpdatedAt,
        remoteUpdatedAt: rawLink.remoteUpdatedAt,
      };
    }
  }
  const syncToken = typeof value.syncToken === "string" && value.syncToken.length > 0 ? value.syncToken : undefined;
  const context = sanitizeConnectionContext(value.context);
  return {
    links,
    ...(syncToken !== undefined ? { syncToken } : {}),
    ...(context !== undefined ? { context } : {}),
  };
}

/**
 * Sealed vault on the existing SanchoDb (same `audit` EnvRow tables and `dek`
 * as `appointments/vault.ts`). Two reserved rows: tokens and sync state.
 */
export function createGoogleCalendarVault(
  db: SanchoDb,
  key: CryptoKey,
  options: GoogleCalendarVaultOptions = {},
): GoogleCalendarVault {
  const expected = options.expectedContext;
  async function loadSealed(rowId: string): Promise<unknown> {
    const row = await db.audit.get(rowId);
    if (!row) return undefined;
    return open(key, row.env);
  }
  async function saveSealed(rowId: string, payload: unknown): Promise<void> {
    await db.audit.put({ id: rowId, createdAt: new Date().toISOString(), env: await seal(key, payload) });
  }
  async function loadRawTokens(): Promise<GoogleTokens | null> {
    const value = await loadSealed(GOOGLE_TOKEN_VAULT_ROW_ID);
    const tokens = isRecord(value) ? value.tokens : undefined;
    return sanitizeGoogleTokens(tokens);
  }
  return {
    async loadTokens() {
      const tokens = await loadRawTokens();
      if (tokens === null) return null;
      if (expected !== undefined && !contextMatches(tokens.context, expected)) return null;
      return tokens;
    },
    async loadStoredTokens() {
      return loadRawTokens();
    },
    async saveTokens(tokens) {
      await saveSealed(GOOGLE_TOKEN_VAULT_ROW_ID, { tokens });
    },
    async clearTokens() {
      await db.audit.delete(GOOGLE_TOKEN_VAULT_ROW_ID);
    },
    async loadState() {
      const value = await loadSealed(GOOGLE_SYNC_STATE_VAULT_ROW_ID);
      const state = sanitizeSyncState(isRecord(value) ? value.state : undefined);
      if (expected !== undefined && !contextMatches(state.context, expected)) return EMPTY_SYNC_STATE;
      return state;
    },
    async saveState(state) {
      await saveSealed(GOOGLE_SYNC_STATE_VAULT_ROW_ID, { state });
    },
    async clearAll() {
      await db.audit.delete(GOOGLE_TOKEN_VAULT_ROW_ID);
      await db.audit.delete(GOOGLE_SYNC_STATE_VAULT_ROW_ID);
    },
  };
}

/** Opens the sealed Google vault, creating the shared `dek` once (add-then-read race, as in vault.ts). */
export async function openGoogleCalendarVault(
  db = new SanchoDb(),
  options: GoogleCalendarVaultOptions = {},
): Promise<GoogleCalendarVault> {
  let row = await db.keys.get("dek");
  if (!row) {
    const key = await createDataKey();
    try {
      await db.keys.add({ id: "dek", key });
    } catch {
      // Lost the create race to another store opener; the stored key wins.
    }
    row = await db.keys.get("dek");
  }
  if (!row) throw new GoogleCalendarError("Google vault: data key unavailable after create", 0, "vault_unavailable");
  return createGoogleCalendarVault(db, row.key, options);
}

/**
 * Session-only vault: tokens/state live in closure memory (lost on reload).
 * This is the safe default before Settings wiring passes the sealed vault.
 */
export function createMemoryGoogleCalendarVault(options: GoogleCalendarVaultOptions = {}): GoogleCalendarVault {
  const expected = options.expectedContext;
  let tokens: GoogleTokens | null = null;
  let state: SyncState = EMPTY_SYNC_STATE;
  return {
    async loadTokens() {
      if (tokens === null) return null;
      if (expected !== undefined && !contextMatches(tokens.context, expected)) return null;
      return tokens;
    },
    async loadStoredTokens() {
      return tokens;
    },
    async saveTokens(next) {
      tokens = next;
    },
    async clearTokens() {
      tokens = null;
    },
    async loadState() {
      if (expected !== undefined && !contextMatches(state.context, expected)) return EMPTY_SYNC_STATE;
      return state;
    },
    async saveState(next) {
      state = next;
    },
    async clearAll() {
      tokens = null;
      state = EMPTY_SYNC_STATE;
    },
  };
}

// ---------------------------------------------------------------------------
// Single-flight refresh, revoke-on-disconnect, callback completion (PR-6a §3.3)
// ---------------------------------------------------------------------------

/** Stamps session context + granted scopes onto freshly exchanged tokens. */
export function withConnectionContext(
  tokens: GoogleTokens,
  context: GoogleConnectionContext,
  nowMs: number,
): GoogleTokens {
  const grantedScopes = tokens.scope !== undefined && tokens.scope.length > 0
    ? parseGrantedScopes(tokens.scope)
    : [GOOGLE_CALENDAR_EVENTS_SCOPE];
  const sameConnection = tokens.context !== undefined && contextMatches(tokens.context, context);
  return {
    ...tokens,
    context: {
      ...context,
      grantedScopes,
      connectedAt: sameConnection && tokens.context ? tokens.context!.connectedAt : new Date(nowMs).toISOString(),
    },
  };
}

export interface GoogleTokenRefresherDeps {
  readonly vault: GoogleCalendarVault;
  readonly config: GoogleOAuthConfig;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly getCachedTokens: () => GoogleTokens | null;
  readonly setCachedTokens: (tokens: GoogleTokens | null) => void;
  /** When set, a cached/stored grant from another context resolves null with zero Google calls. */
  readonly expectedContext?: GoogleConnectionContext;
  /** Called after a terminal `invalid_grant` cleared the vault (hook → disconnected). */
  readonly onTerminalInvalidGrant?: () => void;
}

/**
 * Single-flight refresh latch (design §3.3.2): concurrent proactive and
 * 401-retry refreshes share one in-flight promise, then re-read via the
 * cache/vault. A new refresh token replaces the old in the same sealed
 * write; the connection context is preserved (granted scopes refreshed).
 * Terminal `invalid_grant` clears tokens+state, fires the callback, and
 * resolves null — never a retry loop. Other failures throw typed errors.
 */
export function createSingleFlightTokenRefresher(
  deps: GoogleTokenRefresherDeps,
): () => Promise<GoogleTokens | null> {
  const now = deps.now ?? Date.now;
  let inFlight: Promise<GoogleTokens | null> | null = null;
  return () => {
    if (inFlight !== null) return inFlight;
    inFlight = (async (): Promise<GoogleTokens | null> => {
      const current = deps.getCachedTokens() ?? (await deps.vault.loadTokens());
      if (current === null) return null;
      if (deps.expectedContext !== undefined && !contextMatches(current.context, deps.expectedContext)) return null;
      if (current.refreshToken === undefined) return current;
      try {
        const refreshed = await refreshAccessToken(
          { fetch: deps.fetch, now },
          deps.config,
          current.refreshToken,
        );
        const next = current.context !== undefined
          ? withConnectionContext(refreshed, current.context, now())
          : refreshed;
        deps.setCachedTokens(next);
        await deps.vault.saveTokens(next);
        return next;
      } catch (error) {
        if (error instanceof GoogleCalendarError && error.code === "invalid_grant") {
          deps.setCachedTokens(null);
          await deps.vault.clearAll();
          deps.onTerminalInvalidGrant?.();
          return null;
        }
        throw error;
      }
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}

export interface GoogleDisconnectResult {
  readonly revoke: GoogleRevokeResult;
  readonly cleared: true;
}

/**
 * Revoke-before-clear (design §3.3.1): reads the raw stored grant (context
 * guard bypassed, revoke-only), revokes at Google, then ALWAYS clears the
 * sealed rows locally — even when revocation fails, the failure is typed in
 * the result (surface "remove Sancho's access in your Google Account") and
 * local disconnect still succeeds. Remote events are left untouched.
 */
export async function revokeAndClearGoogleVault(
  vault: GoogleCalendarVault,
  deps: GoogleRevokeDeps = {},
): Promise<GoogleDisconnectResult> {
  const tokens = await vault.loadStoredTokens().catch(() => null);
  const revoke = await revokeGoogleTokens(deps, tokens);
  await vault.clearAll();
  return { revoke, cleared: true };
}

/** Revoke-only variant for delete-all: purge clears the rows right after. */
export async function revokeStoredGoogleTokens(
  vault: GoogleCalendarVault,
  deps: GoogleRevokeDeps = {},
): Promise<GoogleRevokeResult> {
  const tokens = await vault.loadStoredTokens().catch(() => null);
  return revokeGoogleTokens(deps, tokens);
}

export interface CompleteGoogleOAuthRedirectDeps {
  readonly config?: GoogleOAuthConfig;
  readonly pendingAuthStore: PendingAuthStore;
  readonly vault: GoogleCalendarVault;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** Session identity stamped onto the stored tokens. Defaults to local device identity. */
  readonly context?: GoogleConnectionContext;
}

/**
 * Callback completion (design §3.3.3): pending verifier/state are cleared
 * on ANY attempt (mismatch/error included) before any exchange; state must
 * match; the exchange validates Bearer type + granted `calendar.events`
 * scope (in `parseGoogleTokens`); success stamps the session context and
 * saves sealed tokens. Returns true only when tokens were stored.
 */
export async function completeGoogleOAuthRedirect(
  deps: CompleteGoogleOAuthRedirectDeps,
  url: string,
): Promise<boolean> {
  const parsed = parseOAuthRedirect(url);
  const pending = deps.pendingAuthStore.load();
  deps.pendingAuthStore.clear();
  if (!parsed.ok || deps.config === undefined || pending === null || parsed.state !== pending.state) {
    return false;
  }
  try {
    const now = deps.now ?? Date.now;
    const tokens = await exchangeAuthorizationCode(
      { fetch: deps.fetch, now },
      deps.config,
      { code: parsed.code, codeVerifier: pending.codeVerifier },
    );
    const stamped = withConnectionContext(tokens, deps.context ?? LOCAL_GOOGLE_CONTEXT, now());
    await deps.vault.saveTokens(stamped);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Calendar API client
// ---------------------------------------------------------------------------

export interface GoogleCalendarClientDeps {
  readonly fetch?: typeof fetch;
  /** Current access token; called per request (after any refresh). */
  readonly getAccessToken: () => Promise<string | null>;
  /** On a 401, refresh once and retry. Returns the new access token. */
  readonly refreshAccessToken?: () => Promise<string | null>;
  readonly baseUrl?: string;
}

export interface ListGoogleEventsOptions {
  readonly calendarId?: string;
  readonly syncToken?: string;
  readonly showDeleted?: boolean;
  readonly timeMin?: string;
  readonly timeMax?: string;
}

export interface GoogleEventsListResult {
  readonly events: readonly GoogleCalendarEventResource[];
  readonly nextSyncToken?: string;
}

export interface GoogleCalendarClient {
  insertEvent(event: GoogleCalendarEventResource, calendarId?: string): Promise<GoogleCalendarEventResource>;
  patchEvent(googleEventId: string, event: GoogleCalendarEventResource, calendarId?: string): Promise<GoogleCalendarEventResource>;
  deleteEvent(googleEventId: string, calendarId?: string): Promise<void>;
  listEvents(options?: ListGoogleEventsOptions): Promise<GoogleEventsListResult>;
}

function escapeCalendarId(calendarId: string): string {
  return encodeURIComponent(calendarId);
}

async function calendarErrorOf(response: Response): Promise<GoogleCalendarError> {
  let code: string | undefined;
  try {
    const body: unknown = await response.clone().json();
    if (isRecord(body) && isRecord(body.error) && typeof body.error.message === "string") {
      code = body.error.message;
    }
  } catch {
    // Status alone is the signal for non-JSON bodies.
  }
  return new GoogleCalendarError("Google Calendar request was rejected", response.status, code);
}

export function createGoogleCalendarClient(deps: GoogleCalendarClientDeps): GoogleCalendarClient {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const baseUrl = (deps.baseUrl ?? GOOGLE_CALENDAR_API_BASE).replace(/\/+$/, "");

  async function request(path: string, init: RequestInit): Promise<Response> {
    const token = await deps.getAccessToken();
    if (!token) {
      throw new GoogleCalendarError("No Google access token available", 401, "unauthenticated");
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      ...((init.headers ?? {}) as Record<string, string>),
    };
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, { ...init, headers });
    } catch {
      throw new GoogleCalendarError("Google Calendar request failed before reaching Google", 0, "network_error");
    }
    if (response.status === 401 && deps.refreshAccessToken) {
      const refreshed = await deps.refreshAccessToken();
      if (refreshed) {
        try {
          response = await fetchImpl(`${baseUrl}${path}`, {
            ...init,
            headers: { ...headers, authorization: `Bearer ${refreshed}` },
          });
        } catch {
          throw new GoogleCalendarError("Google Calendar request failed before reaching Google", 0, "network_error");
        }
      }
    }
    return response;
  }

  async function readEvent(response: Response): Promise<GoogleCalendarEventResource> {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new GoogleCalendarError("Google Calendar response was not JSON", response.status, "invalid_response");
    }
    if (!isRecord(body)) {
      throw new GoogleCalendarError("Google Calendar response had an unexpected shape", response.status, "invalid_response");
    }
    return body as GoogleCalendarEventResource;
  }

  function eventsPath(calendarId?: string): string {
    return `/calendars/${escapeCalendarId(calendarId ?? "primary")}/events`;
  }

  return {
    async insertEvent(event, calendarId) {
      const response = await request(eventsPath(calendarId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(event),
      });
      if (!response.ok) throw await calendarErrorOf(response);
      return readEvent(response);
    },
    async patchEvent(googleEventId, event, calendarId) {
      const response = await request(`${eventsPath(calendarId)}/${encodeURIComponent(googleEventId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(event),
      });
      if (!response.ok) throw await calendarErrorOf(response);
      return readEvent(response);
    },
    async deleteEvent(googleEventId, calendarId) {
      const response = await request(`${eventsPath(calendarId)}/${encodeURIComponent(googleEventId)}`, { method: "DELETE" });
      if (!response.ok) throw await calendarErrorOf(response);
    },
    async listEvents(options: ListGoogleEventsOptions = {}) {
      const events: GoogleCalendarEventResource[] = [];
      let pageToken: string | undefined;
      let nextSyncToken: string | undefined;
      // Follow nextPageToken to completion; nextSyncToken only arrives on the final page.
      for (;;) {
        const query = new URLSearchParams();
        if (options.syncToken && pageToken === undefined) query.set("syncToken", options.syncToken);
        if (pageToken !== undefined) query.set("pageToken", pageToken);
        if (options.showDeleted !== undefined) query.set("showDeleted", String(options.showDeleted));
        if (options.timeMin !== undefined) query.set("timeMin", options.timeMin);
        if (options.timeMax !== undefined) query.set("timeMax", options.timeMax);
        query.set("maxResults", "250");
        const suffix = query.toString();
        const response = await request(`${eventsPath(options.calendarId)}${suffix ? `?${suffix}` : ""}`, { method: "GET" });
        if (!response.ok) throw await calendarErrorOf(response);
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          throw new GoogleCalendarError("Google Calendar response was not JSON", response.status, "invalid_response");
        }
        if (!isRecord(body) || (body.items !== undefined && !Array.isArray(body.items))) {
          throw new GoogleCalendarError("Google Calendar response had an unexpected shape", response.status, "invalid_response");
        }
        for (const item of (body.items as unknown[] | undefined) ?? []) {
          if (isRecord(item)) events.push(item as GoogleCalendarEventResource);
        }
        if (typeof body.nextSyncToken === "string") nextSyncToken = body.nextSyncToken;
        pageToken = typeof body.nextPageToken === "string" && body.nextPageToken.length > 0 ? body.nextPageToken : undefined;
        if (pageToken === undefined) break;
      }
      return { events, ...(nextSyncToken !== undefined ? { nextSyncToken } : {}) };
    },
  };
}

// ---------------------------------------------------------------------------
// Sync runner (effectful shell over the pure planSync)
// ---------------------------------------------------------------------------

export type GoogleSyncResult =
  | {
      readonly ok: true;
      readonly plan: SyncPlan;
      readonly state: SyncState;
      readonly patches: readonly SyncLocalPatch[];
    }
  | {
      readonly ok: false;
      readonly reason: "network_error" | "http_error" | "unauthenticated" | "sync_token_expired" | "not_configured";
      readonly status: number;
      readonly message: string;
      readonly completedOps: number;
    };

export interface RunGoogleSyncDeps {
  readonly client: GoogleCalendarClient;
  readonly local: readonly AppointmentRecordV1[];
  readonly state: SyncState;
  /** Builds the insert/PATCH body for a record. Defaults to `appointmentToGoogleEvent`. */
  readonly buildEvent?: (record: AppointmentRecordV1) => GoogleCalendarEventResource;
  readonly calendarId?: string;
}

function syncFailure(error: unknown, completedOps: number): Extract<GoogleSyncResult, { ok: false }> {
  if (error instanceof GoogleCalendarError) {
    const reason =
      error.status === 0
        ? "network_error"
        : error.status === 401
          ? "unauthenticated"
          : error.status === 410
            ? "sync_token_expired"
            : "http_error";
    return { ok: false, reason, status: error.status, message: error.message, completedOps };
  }
  return { ok: false, reason: "network_error", status: 0, message: "Google sync failed before completing", completedOps };
}

/**
 * One sync round: pull (incremental when a syncToken exists), plan, execute
 * creates/updates/deletes + duplicate cleanup, and return the next state.
 * Network/HTTP failures resolve as typed `{ ok: false }` results — never
 * thrown — so the caller can keep the local list untouched and retry later.
 * On failure the caller persists nothing; completed pushes are rediscovered
 * on the next pull via the `sanchoAppointmentId` extended property.
 */
export async function runGoogleSync(deps: RunGoogleSyncDeps): Promise<GoogleSyncResult> {
  const buildEvent = deps.buildEvent ?? ((record) => appointmentToGoogleEvent(record));
  let completedOps = 0;
  let pulled: GoogleEventsListResult;
  try {
    pulled = await deps.client.listEvents({
      syncToken: deps.state.syncToken,
      showDeleted: true,
      calendarId: deps.calendarId,
    });
  } catch (error) {
    return syncFailure(error, 0);
  }

  const plan = planSync(deps.local, pulled.events, deps.state, {
    remoteIsComplete: deps.state.syncToken === undefined,
  });

  const localById = new Map<string, AppointmentRecordV1>();
  for (const record of deps.local) localById.set(record.id, record);
  const remoteBySanchoId = new Map<string, GoogleCalendarEventResource>();
  for (const event of pulled.events) {
    const sanchoId = googleEventAppointmentId(event);
    if (sanchoId !== undefined && event.id) {
      const existing = remoteBySanchoId.get(sanchoId);
      if (!existing || Date.parse(event.updated ?? "") >= Date.parse(existing.updated ?? "")) {
        remoteBySanchoId.set(sanchoId, event);
      }
    }
  }

  const links: Record<string, SyncState["links"][string]> = {};
  for (const id of plan.unchangedIds) {
    const previous = deps.state.links[id];
    const remote = remoteBySanchoId.get(id);
    const record = localById.get(id);
    if (previous) {
      links[id] = previous;
    } else if (remote?.id && record) {
      links[id] = { googleEventId: remote.id, localUpdatedAt: record.updatedAt, remoteUpdatedAt: remote.updated ?? record.updatedAt };
    }
  }
  for (const patch of plan.applyLocal) {
    if (patch.action === "upsert") {
      links[patch.id] = { googleEventId: patch.googleEventId, localUpdatedAt: patch.updatedAt, remoteUpdatedAt: patch.updatedAt };
    }
  }

  try {
    for (const record of plan.create) {
      const created = await deps.client.insertEvent(buildEvent(record), deps.calendarId);
      completedOps += 1;
      if (created.id) {
        links[record.id] = {
          googleEventId: created.id,
          localUpdatedAt: record.updatedAt,
          remoteUpdatedAt: created.updated ?? record.updatedAt,
        };
      }
    }
    for (const entry of plan.update) {
      const updated = await deps.client.patchEvent(entry.googleEventId, buildEvent(entry.appointment), deps.calendarId);
      completedOps += 1;
      links[entry.appointment.id] = {
        googleEventId: entry.googleEventId,
        localUpdatedAt: entry.appointment.updatedAt,
        remoteUpdatedAt: updated.updated ?? deps.state.links[entry.appointment.id]?.remoteUpdatedAt ?? entry.appointment.updatedAt,
      };
    }
    for (const entry of [...plan.deleteRemote, ...plan.deleteDuplicateRemote]) {
      await deps.client.deleteEvent(entry.googleEventId, deps.calendarId);
      completedOps += 1;
      if (plan.deleteRemote.some((item) => item.id === entry.id && item.googleEventId === entry.googleEventId)) {
        delete links[entry.id];
      }
    }
  } catch (error) {
    return syncFailure(error, completedOps);
  }

  return {
    ok: true,
    plan,
    patches: plan.applyLocal,
    state: { links, ...(pulled.nextSyncToken !== undefined ? { syncToken: pulled.nextSyncToken } : deps.state.syncToken !== undefined ? { syncToken: deps.state.syncToken } : {}) },
  };
}

// ---------------------------------------------------------------------------
// ClinicAppointment updatedAt tracking (vault rows carry no timestamps)
// ---------------------------------------------------------------------------

/**
 * Derives per-appointment `updatedAt` stamps from vault-list changes: a row
 * whose JSON fingerprint changed gets `nowIso`; unchanged rows keep their
 * stamp. Pure and testable. First pass stamps every row as "now" — safe
 * degradation: the next sync pushes updates (idempotent via the extended
 * property) instead of duplicating. Persistent per-row timestamps in the
 * vault payload are a follow-up owned by `vault.ts` (out of this lease).
 */
export function clinicUpdatedAtMap(
  previous: ReadonlyMap<string, { readonly fingerprint: string; readonly updatedAt: string }>,
  list: readonly ClinicAppointment[],
  nowIso: string,
): Map<string, string> {
  const stamps = new Map<string, string>();
  for (const appointment of list) {
    const fingerprint = JSON.stringify(appointment);
    const prior = previous.get(appointment.id);
    stamps.set(appointment.id, prior && prior.fingerprint === fingerprint ? prior.updatedAt : nowIso);
  }
  return stamps;
}

export function clinicFingerprintMap(
  list: readonly ClinicAppointment[],
  stamps: ReadonlyMap<string, string>,
): ReadonlyMap<string, { readonly fingerprint: string; readonly updatedAt: string }> {
  const out = new Map<string, { fingerprint: string; updatedAt: string }>();
  for (const appointment of list) {
    out.set(appointment.id, { fingerprint: JSON.stringify(appointment), updatedAt: stamps.get(appointment.id) ?? "" });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pending-auth store (PKCE verifier + state across the OAuth redirect only)
// ---------------------------------------------------------------------------

export interface PendingAuth {
  readonly codeVerifier: string;
  readonly state: string;
}

export interface PendingAuthStore {
  load(): PendingAuth | null;
  save(pending: PendingAuth): void;
  clear(): void;
}

export function createMemoryPendingAuthStore(): PendingAuthStore {
  let pending: PendingAuth | null = null;
  return {
    load: () => pending,
    save: (next) => {
      pending = next;
    },
    clear: () => {
      pending = null;
    },
  };
}

// ---------------------------------------------------------------------------
// React hook (Settings toggle surface; additive — no Settings edit here)
// ---------------------------------------------------------------------------

export type GoogleSyncConnectionStatus =
  | "not_configured"
  | "disconnected"
  | "connecting"
  | "connected"
  | "syncing"
  | "error";

export interface GoogleSyncHookConflict {
  readonly appointment: ClinicAppointment | undefined;
  readonly googleEventId: string;
  readonly winner: "local" | "remote";
  readonly localUpdatedAt: string;
  readonly remoteUpdatedAt: string;
}

export interface UseGoogleCalendarSyncOptions {
  readonly config?: GoogleOAuthConfig;
  /** Sealed vault preferred; defaults to session-only in-memory storage. */
  readonly vault?: GoogleCalendarVault;
  readonly pendingAuthStore?: PendingAuthStore;
  readonly fetch?: typeof fetch;
  readonly appointments: readonly ClinicAppointment[];
  /** Caller persists the patched list (e.g. `appointmentVault.saveAll`). */
  readonly onAppointmentsChange: (next: readonly ClinicAppointment[]) => void | Promise<void>;
  readonly timeZone?: string;
  readonly now?: () => number;
  /**
   * Session identity tokens must belong to (design §3.3.4). Defaults to the
   * device-local identity; a stored grant for any other tenant/subject is
   * treated as disconnected (zero Google calls) until Disconnect revokes it.
   */
  readonly connectionContext?: GoogleConnectionContext;
}

export interface UseGoogleCalendarSyncResult {
  readonly status: GoogleSyncConnectionStatus;
  readonly conflicts: readonly GoogleSyncHookConflict[];
  readonly lastResult: GoogleSyncResult | null;
  /** Builds the authorization URL for the caller to navigate to; null when unconfigured. */
  connect(): Promise<string | null>;
  /** Completes the OAuth flow from the callback URL. True when tokens were stored. */
  handleRedirect(url: string): Promise<boolean>;
  syncNow(): Promise<GoogleSyncResult>;
  /**
   * Revokes the grant at Google, then clears local tokens + sync state
   * (always, even if revocation fails — the typed result says so). Remote
   * events are left untouched.
   */
  disconnect(): Promise<GoogleDisconnectResult>;
}

export function useGoogleCalendarSync(options: UseGoogleCalendarSyncOptions): UseGoogleCalendarSyncResult {
  const vaultRef = useRef<GoogleCalendarVault | null>(null);
  vaultRef.current ??= options.vault ?? createMemoryGoogleCalendarVault();
  const pendingRef = useRef<PendingAuthStore | null>(null);
  pendingRef.current ??= options.pendingAuthStore ?? createMemoryPendingAuthStore();
  const tokensRef = useRef<GoogleTokens | null>(null);
  const stampsRef = useRef<ReadonlyMap<string, { readonly fingerprint: string; readonly updatedAt: string }>>(new Map());
  const appointmentsRef = useRef(options.appointments);
  appointmentsRef.current = options.appointments;

  const [status, setStatus] = useState<GoogleSyncConnectionStatus>(options.config ? "disconnected" : "not_configured");
  const [conflicts, setConflicts] = useState<readonly GoogleSyncHookConflict[]>([]);
  const [lastResult, setLastResult] = useState<GoogleSyncResult | null>(null);

  const now = options.now ?? Date.now;
  const fetchImpl = options.fetch;
  const expectedContext = options.connectionContext ?? LOCAL_GOOGLE_CONTEXT;
  const refresherRef = useRef<(() => Promise<GoogleTokens | null>) | null>(null);

  function getRefresher(): (() => Promise<GoogleTokens | null>) | null {
    if (!options.config) return null;
    refresherRef.current ??= createSingleFlightTokenRefresher({
      vault: vaultRef.current!,
      config: options.config,
      ...(fetchImpl !== undefined ? { fetch: fetchImpl } : {}),
      now,
      getCachedTokens: () => tokensRef.current,
      setCachedTokens: (next) => {
        tokensRef.current = next;
      },
      expectedContext,
      onTerminalInvalidGrant: () => setStatus("disconnected"),
    });
    return refresherRef.current;
  }

  /** Defence in depth over the vault guard: a grant for another context never reaches Google. */
  function guardedTokens(tokens: GoogleTokens | null): GoogleTokens | null {
    if (tokens === null) return null;
    return contextMatches(tokens.context, expectedContext) ? tokens : null;
  }

  useEffect(() => {
    let alive = true;
    void (async () => {
      const tokens = guardedTokens(await vaultRef.current!.loadTokens());
      tokensRef.current = tokens;
      if (alive) setStatus(tokens ? "connected" : options.config ? "disconnected" : "not_configured");
    })();
    return () => {
      alive = false;
    };
    // Mount-only: reconnect state is read once from the vault.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function ensureAccessToken(): Promise<string | null> {
    const vault = vaultRef.current!;
    let tokens = tokensRef.current ?? guardedTokens(await vault.loadTokens());
    if (!tokens) return null;
    tokensRef.current = tokens;
    if (tokensExpired(tokens, now()) && tokens.refreshToken && options.config) {
      const refresher = getRefresher();
      const refreshed = refresher !== null ? await refresher() : null;
      if (refreshed === null) return null; // terminal invalid_grant already cleared the vault
      tokens = refreshed;
    }
    return tokens.accessToken;
  }

  return {
    status,
    conflicts,
    lastResult,

    async connect() {
      if (!options.config) {
        setStatus("not_configured");
        return null;
      }
      // One connection per tenant/subject/device (design §3.3.4): connecting
      // over any stored grant (e.g. a mismatched-context one) revokes+clears
      // it first, so a second account never inherits the first one's rows.
      const vault = vaultRef.current!;
      const stored = await vault.loadStoredTokens().catch(() => null);
      if (stored !== null) {
        await revokeAndClearGoogleVault(vault, fetchImpl !== undefined ? { fetch: fetchImpl } : {});
        tokensRef.current = null;
      }
      const pkce = await createPkcePair();
      const state = createOAuthState();
      pendingRef.current!.save({ codeVerifier: pkce.codeVerifier, state });
      setStatus("connecting");
      return buildAuthorizationUrl(options.config, pkce, state);
    },

    async handleRedirect(url: string) {
      const ok = await completeGoogleOAuthRedirect(
        {
          vault: vaultRef.current!,
          pendingAuthStore: pendingRef.current!,
          ...(options.config !== undefined ? { config: options.config } : {}),
          ...(fetchImpl !== undefined ? { fetch: fetchImpl } : {}),
          now,
          context: expectedContext,
        },
        url,
      );
      if (!ok) {
        setStatus("error");
        return false;
      }
      tokensRef.current = guardedTokens(await vaultRef.current!.loadTokens());
      setStatus("connected");
      return true;
    },

    async syncNow() {
      if (!options.config) {
        const failure: GoogleSyncResult = {
          ok: false,
          reason: "not_configured",
          status: 0,
          message: "Google Calendar sync is not configured",
          completedOps: 0,
        };
        setLastResult(failure);
        return failure;
      }
      const vault = vaultRef.current!;
      const initialToken = await ensureAccessToken().catch(() => null);
      if (!initialToken) {
        const failure: GoogleSyncResult = {
          ok: false,
          reason: "unauthenticated",
          status: 401,
          message: "Google Calendar is not connected",
          completedOps: 0,
        };
        setStatus("disconnected");
        setLastResult(failure);
        return failure;
      }
      setStatus("syncing");
      const client = createGoogleCalendarClient({
        fetch: fetchImpl,
        getAccessToken: async () => tokensRef.current?.accessToken ?? (await ensureAccessToken()),
        refreshAccessToken: async () => {
          const refresher = getRefresher();
          if (refresher === null) return null;
          const refreshed = await refresher();
          return refreshed?.accessToken ?? null;
        },
      });

      const nowIso = new Date(now()).toISOString();
      const list = appointmentsRef.current;
      const stamps = clinicUpdatedAtMap(stampsRef.current, list, nowIso);
      stampsRef.current = clinicFingerprintMap(list, stamps);
      const clinicById = new Map(list.map((appointment) => [appointment.id, appointment] as const));
      const records = list.map((appointment) =>
        clinicAppointmentToSyncRecord(appointment, { updatedAt: stamps.get(appointment.id) ?? nowIso }),
      );
      const priorState = await vault.loadState();
      const result = await runGoogleSync({
        client,
        local: records,
        state: priorState,
        buildEvent: (record) => {
          const clinic = clinicById.get(record.id);
          return clinic
            ? clinicAppointmentToGoogleEvent(clinic, {
                updatedAt: record.updatedAt,
                ...(options.timeZone !== undefined ? { timeZone: options.timeZone } : {}),
              })
            : appointmentToGoogleEvent(record, options.timeZone !== undefined ? { timeZone: options.timeZone } : {});
        },
      });
      setLastResult(result);
      if (!result.ok) {
        if (result.reason === "sync_token_expired") {
          await vault.saveState({ links: priorState.links, context: expectedContext });
        }
        setStatus(result.reason === "unauthenticated" ? "disconnected" : "error");
        return result;
      }

      let nextList = list;
      for (const patch of result.patches) {
        nextList = applySyncPatchToClinicAppointments(nextList, patch);
      }
      if (nextList !== list) {
        await options.onAppointmentsChange(nextList);
        const nextStamps = clinicUpdatedAtMap(stampsRef.current, nextList, nowIso);
        // Remote-applied rows take the remote timestamp as their local stamp.
        for (const patch of result.patches) {
          if (patch.action === "upsert") nextStamps.set(patch.id, patch.updatedAt);
        }
        stampsRef.current = clinicFingerprintMap(nextList, nextStamps);
      }
      await vault.saveState({ ...result.state, context: expectedContext });
      const nextById = new Map(nextList.map((appointment) => [appointment.id, appointment] as const));
      setConflicts(
        result.plan.conflicts.map((conflict: SyncConflict) => ({
          appointment: nextById.get(conflict.id),
          googleEventId: conflict.googleEventId,
          winner: conflict.winner,
          localUpdatedAt: conflict.localUpdatedAt,
          remoteUpdatedAt: conflict.remoteUpdatedAt,
        })),
      );
      setStatus("connected");
      return result;
    },

    async disconnect() {
      const result = await revokeAndClearGoogleVault(
        vaultRef.current!,
        fetchImpl !== undefined ? { fetch: fetchImpl } : {},
      );
      tokensRef.current = null;
      setConflicts([]);
      setStatus(options.config ? "disconnected" : "not_configured");
      return result;
    },
  };
}
