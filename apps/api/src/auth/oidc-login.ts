import { createHash, randomBytes } from "node:crypto";
import type { TenantContext, TenantRole } from "@sancho/core";
import { OidcConfigError, OidcVerifier, UnauthenticatedError, type OidcVerifierOptions } from "../middleware/auth.js";

export const SESSION_COOKIE_NAME = "sancho_session";

export interface AuthSession {
  readonly subjectId: string;
  readonly organizationId: string;
  readonly roles: readonly TenantRole[];
  readonly amr: readonly string[];
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

export type SessionLookup =
  | { readonly status: "active"; readonly session: AuthSession }
  | { readonly status: "expired" }
  | { readonly status: "missing" };

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Server-side opaque session store. Cookies carry only the random handle; state stays here. */
export class AuthSessionStore {
  readonly #sessions = new Map<string, AuthSession>();
  readonly #now: () => number;

  constructor(options: { readonly now?: () => number } = {}) {
    this.#now = options.now ?? (() => Date.now());
  }

  create(input: Omit<AuthSession, "createdAtMs" | "expiresAtMs">, ttlMs: number): { readonly token: string; readonly session: AuthSession } {
    const token = randomBytes(32).toString("base64url");
    const now = this.#now();
    const session: AuthSession = { ...input, createdAtMs: now, expiresAtMs: now + ttlMs };
    this.#sessions.set(sha256Hex(token), session);
    return { token, session };
  }

  lookup(token: string): SessionLookup {
    if (token.trim().length === 0) return { status: "missing" };
    const key = sha256Hex(token);
    const session = this.#sessions.get(key);
    if (session === undefined) return { status: "missing" };
    if (this.#now() >= session.expiresAtMs) return { status: "expired" };
    return { status: "active", session };
  }

  revoke(token: string): boolean {
    return this.#sessions.delete(sha256Hex(token));
  }

  /** Test/ops seam: revoke every session. */
  clear(): void {
    this.#sessions.clear();
  }
}

export function parseCookieHeader(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    if (value.length === 0) return undefined;
    try {
      return decodeURIComponent(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export interface OidcLoginOptions {
  readonly issuer: string;
  readonly issuerUrl: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly redirectUri: string;
  readonly scopes?: string;
  readonly jwksJson?: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly sessionTtlMs?: number;
  readonly transactionTtlMs?: number;
  readonly secureCookies?: boolean;
  readonly sessions?: AuthSessionStore;
  /** Maps verified id_token claims to a tenant context; throws ApiError on missing tenant claims. */
  readonly mapClaims: (claims: Record<string, unknown>) => TenantContext;
}

interface LoginTransaction {
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly expiresAtMs: number;
}

interface DiscoveryMetadata {
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly fetchedAtMs: number;
}

const DISCOVERY_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
const DEFAULT_TRANSACTION_TTL_MS = 10 * 60 * 1000;
const DEFAULT_SESSION_TTL_MS = 60 * 60 * 1000;

function isSecureEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    const loopback =
      url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1" || url.hostname === "[::1]";
    return (
      url.username.length === 0 &&
      url.password.length === 0 &&
      url.hash.length === 0 &&
      (url.protocol === "https:" || (url.protocol === "http:" && loopback))
    );
  } catch {
    return false;
  }
}

function normalizeIssuer(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

/**
 * Browser OIDC Authorization Code + PKCE login against a standards-compliant
 * identity provider. The client secret, code verifier, tokens and session
 * state stay server-side; the browser only receives a random HttpOnly cookie.
 */
export class OidcLoginService {
  readonly #issuer: string;
  readonly #issuerUrl: string;
  readonly #clientId: string;
  readonly #clientSecret: string | undefined;
  readonly #redirectUri: string;
  readonly #scopes: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #sessionTtlMs: number;
  readonly #transactionTtlMs: number;
  readonly #secureCookies: boolean;
  readonly #verifier: OidcVerifier;
  readonly #mapClaims: (claims: Record<string, unknown>) => TenantContext;
  readonly #transactions = new Map<string, LoginTransaction>();
  readonly #sessions: AuthSessionStore;
  #metadata: DiscoveryMetadata | undefined;

  constructor(options: OidcLoginOptions) {
    this.#issuer = normalizeIssuer(options.issuer);
    this.#issuerUrl = normalizeIssuer(options.issuerUrl);
    this.#clientId = options.clientId.trim();
    this.#clientSecret = options.clientSecret?.trim() || undefined;
    this.#redirectUri = options.redirectUri.trim();
    if (this.#clientId.length === 0) throw new OidcConfigError("OIDC_CLIENT_ID must not be blank");
    if (!isSecureEndpoint(this.#redirectUri)) {
      throw new OidcConfigError("OIDC_REDIRECT_URI must be an absolute https endpoint (loopback http allowed)");
    }
    this.#scopes = (options.scopes ?? "openid profile email").trim() || "openid profile email";
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? (() => Date.now());
    this.#sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.#transactionTtlMs = options.transactionTtlMs ?? DEFAULT_TRANSACTION_TTL_MS;
    this.#secureCookies = options.secureCookies ?? (this.#redirectUri.startsWith("https:") || this.#issuerUrl.startsWith("https:"));
    this.#sessions = options.sessions ?? new AuthSessionStore({ now: this.#now });
    this.#mapClaims = options.mapClaims;
    const verifierOptions: OidcVerifierOptions = {
      issuer: this.#issuer,
      audience: this.#clientId,
      ...(options.jwksJson !== undefined && options.jwksJson.trim().length > 0
        ? { jwksJson: options.jwksJson }
        : {}),
      issuerUrl: this.#issuerUrl,
      fetch: this.#fetch,
      now: this.#now,
    };
    this.#verifier = new OidcVerifier(verifierOptions);
  }

  get sessions(): AuthSessionStore {
    return this.#sessions;
  }

  get clientId(): string {
    return this.#clientId;
  }

  get issuer(): string {
    return this.#issuer;
  }

  get scopes(): string {
    return this.#scopes;
  }

  get redirectUri(): string {
    return this.#redirectUri;
  }

  async #discover(): Promise<DiscoveryMetadata> {
    const cached = this.#metadata;
    if (cached !== undefined && this.#now() - cached.fetchedAtMs < DISCOVERY_TTL_MS) return cached;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await this.#fetch(`${this.#issuerUrl}/.well-known/openid-configuration`, {
        signal: controller.signal,
        headers: { accept: "application/json" },
      });
      if (!response.ok) throw new UnauthenticatedError("malformed");
      const doc = (await response.json()) as unknown;
      if (typeof doc !== "object" || doc === null || Array.isArray(doc)) throw new UnauthenticatedError("malformed");
      const record = doc as Record<string, unknown>;
      const authorizationEndpoint = record.authorization_endpoint;
      const tokenEndpoint = record.token_endpoint;
      if (
        typeof authorizationEndpoint !== "string" ||
        typeof tokenEndpoint !== "string" ||
        !isSecureEndpoint(authorizationEndpoint) ||
        !isSecureEndpoint(tokenEndpoint)
      ) {
        throw new UnauthenticatedError("malformed");
      }
      const metadata: DiscoveryMetadata = {
        authorizationEndpoint,
        tokenEndpoint,
        fetchedAtMs: this.#now(),
      };
      this.#metadata = metadata;
      return metadata;
    } catch (error) {
      if (error instanceof UnauthenticatedError) throw error;
      throw new UnauthenticatedError("malformed");
    } finally {
      clearTimeout(timer);
    }
  }

  async authorizationUrl(): Promise<string> {
    const metadata = await this.#discover();
    const state = randomBytes(24).toString("base64url");
    const nonce = randomBytes(24).toString("base64url");
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    this.#transactions.set(sha256Hex(state), {
      nonce,
      codeVerifier,
      expiresAtMs: this.#now() + this.#transactionTtlMs,
    });
    const url = new URL(metadata.authorizationEndpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.#clientId);
    url.searchParams.set("redirect_uri", this.#redirectUri);
    url.searchParams.set("scope", this.#scopes);
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  }

  #consumeTransaction(state: string): LoginTransaction {
    const key = sha256Hex(state);
    const transaction = this.#transactions.get(key);
    this.#transactions.delete(key);
    if (transaction === undefined || this.#now() >= transaction.expiresAtMs) throw new UnauthenticatedError("malformed");
    return transaction;
  }

  async #exchangeCode(code: string, transaction: LoginTransaction): Promise<Record<string, unknown>> {
    const metadata = await this.#discover();
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.#redirectUri,
      client_id: this.#clientId,
      code_verifier: transaction.codeVerifier,
    });
    if (this.#clientSecret !== undefined) body.set("client_secret", this.#clientSecret);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await this.#fetch(metadata.tokenEndpoint, {
        method: "POST",
        signal: controller.signal,
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
      if (!response.ok) throw new UnauthenticatedError("malformed");
      const payload = (await response.json()) as unknown;
      if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
        throw new UnauthenticatedError("malformed");
      }
      return payload as Record<string, unknown>;
    } catch (error) {
      if (error instanceof UnauthenticatedError) throw error;
      throw new UnauthenticatedError("malformed");
    } finally {
      clearTimeout(timer);
    }
  }

  async handleCallback(params: {
    readonly code?: string;
    readonly state?: string;
    readonly error?: string;
  }): Promise<{ readonly token: string; readonly session: AuthSession }> {
    if (params.error !== undefined && params.error.length > 0) throw new UnauthenticatedError("malformed");
    if (params.state === undefined || params.state.length === 0) throw new UnauthenticatedError("malformed");
    const transaction = this.#consumeTransaction(params.state);
    if (params.code === undefined || params.code.length === 0) throw new UnauthenticatedError("malformed");
    const tokens = await this.#exchangeCode(params.code, transaction);
    const idToken = tokens.id_token;
    if (typeof idToken !== "string" || idToken.length === 0) throw new UnauthenticatedError("malformed");
    const claims = await this.#verifier.verifyToken(idToken);
    if (typeof claims.sub !== "string" || claims.sub.trim().length === 0) throw new UnauthenticatedError("malformed");
    if (claims.nonce !== transaction.nonce) throw new UnauthenticatedError("malformed");
    const context = this.#mapClaims(claims);
    const amr = Array.isArray(claims.amr)
      ? claims.amr.filter((value): value is string => typeof value === "string")
      : typeof claims.amr === "string"
        ? [claims.amr]
        : [];
    const created = this.#sessions.create(
      {
        subjectId: context.subjectId,
        organizationId: context.organizationId,
        roles: context.roles,
        amr,
      },
      this.#sessionTtlMs,
    );
    return { token: created.token, session: created.session };
  }

  cookieHeader(token: string, maxAgeSeconds: number): string {
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${maxAgeSeconds}`,
    ];
    if (this.#secureCookies) parts.push("Secure");
    return parts.join("; ");
  }

  clearCookieHeader(): string {
    const parts = [`${SESSION_COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
    if (this.#secureCookies) parts.push("Secure");
    return parts.join("; ");
  }

  sessionTtlSeconds(): number {
    return Math.floor(this.#sessionTtlMs / 1000);
  }

  logout(cookieHeader: string | undefined): void {
    const token = parseCookieHeader(cookieHeader, SESSION_COOKIE_NAME);
    if (token !== undefined) this.#sessions.revoke(token);
  }

  lookupSession(cookieHeader: string | undefined): SessionLookup {
    const token = parseCookieHeader(cookieHeader, SESSION_COOKIE_NAME);
    if (token === undefined) return { status: "missing" };
    return this.#sessions.lookup(token);
  }
}
