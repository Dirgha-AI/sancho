import {
  constants,
  createHmac,
  createPublicKey,
  timingSafeEqual,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";
import type { Context } from "hono";
import type { TenantRole } from "@sancho/core";
import { ApiError } from "../errors.js";

export interface JwtVerificationOptions {
  readonly secret: string;
  readonly issuer: string;
  readonly now?: () => number;
}

export interface TestJwtOptions {
  readonly secret: string;
  readonly issuer?: string;
  readonly organizationId?: string;
  readonly subjectId?: string;
  readonly roles?: readonly TenantRole[];
  readonly expiresAt?: number;
  readonly claims?: Readonly<Record<string, unknown>>;
}

/**
 * Internal split of the one generic 401 (E5 design §1.1): the response body stays
 * `unauthenticated` for every reason, but the thrown error carries a reason code so the
 * tenant middleware can audit `authn_failed` with exactly one boolean true. The reason is
 * derived only from verification steps, never from token contents, and is never serialized
 * into the response (`errorBody` reads only `code`/`fields`).
 */
export type AuthFailureReason = "expired" | "bad_signature" | "wrong_issuer" | "malformed";

export class UnauthenticatedError extends ApiError {
  readonly reason: AuthFailureReason;

  constructor(reason: AuthFailureReason) {
    super("unauthenticated");
    this.name = "UnauthenticatedError";
    this.reason = reason;
  }
}

function unauthenticated(reason: AuthFailureReason = "malformed"): UnauthenticatedError {
  return new UnauthenticatedError(reason);
}

function decodeSegment(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) throw unauthenticated();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw unauthenticated();
  return bytes;
}

function parseObject(bytes: Buffer): Record<string, unknown> {
  try {
    const value = JSON.parse(bytes.toString("utf8")) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw unauthenticated();
    return value as Record<string, unknown>;
  } catch {
    throw unauthenticated();
  }
}

/** Verifies an HS256 bearer token without retaining or logging its claims. */
export function verifyBearerJwt(c: Context, options: JwtVerificationOptions): Record<string, unknown> {
  const authorization = c.req.header("Authorization")?.trim() ?? "";
  const parts = authorization.split(/\s+/);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== "bearer" || options.secret.trim().length === 0) {
    throw unauthenticated();
  }
  const encodedHeader = parts[1] ?? "";
  const segments = encodedHeader.split(".");
  if (segments.length !== 3) throw unauthenticated();
  const [headerSegment, payloadSegment, signatureSegment] = segments;
  if (headerSegment === undefined || payloadSegment === undefined || signatureSegment === undefined) {
    throw unauthenticated();
  }
  const header = parseObject(decodeSegment(headerSegment));
  if (header.alg !== "HS256") throw unauthenticated();
  const payload = parseObject(decodeSegment(payloadSegment));
  const now = (options.now ?? (() => Date.now()))();
  const nowSeconds = Math.floor(now / 1000);
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSeconds) {
    throw unauthenticated("expired");
  }
  if (payload.iss !== options.issuer) throw unauthenticated("wrong_issuer");
  if (
    payload.nbf !== undefined &&
    (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf) || payload.nbf > nowSeconds)
  ) {
    throw unauthenticated("malformed");
  }
  const suppliedSignature = decodeSegment(signatureSegment);
  const expectedSignature = createHmac("sha256", options.secret)
    .update(`${headerSegment}.${payloadSegment}`)
    .digest();
  if (suppliedSignature.length !== expectedSignature.length || !timingSafeEqual(suppliedSignature, expectedSignature)) {
    throw unauthenticated("bad_signature");
  }
  return payload;
}

/* ------------------------------------------------------------------ */
/* X5: OIDC bearer tokens verified against a JWKS (RS256 / ES256).     */
/* The shared-secret HS256 path above stays for tests/dev deployments. */
/* ------------------------------------------------------------------ */

/** Construction-time OIDC misconfiguration (bad/blank JWKS, blank issuer). Messages never echo key material. */
export class OidcConfigError extends Error {}

export interface OidcVerifierOptions {
  /** Expected `iss` exactly (trailing slash normalised). */
  readonly issuer: string;
  /** Required `aud` when set (string match, or membership when `aud` is an array). */
  readonly audience?: string;
  /** Inline JWKS JSON (public keys only). Takes precedence over discovery fetches. */
  readonly jwksJson?: string;
  /** Issuer base URL for `/.well-known/openid-configuration` discovery when no inline JWKS is given. */
  readonly issuerUrl?: string;
  /** HTTP client for discovery/JWKS fetches (the app fetch seam). Defaults to global fetch. */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

interface ParsedJwk {
  readonly kid?: string;
  readonly kty: "RSA" | "EC";
  readonly key: KeyObject;
}

const MAX_JWKS_KEYS = 32;
const REMOTE_JWKS_TTL_MS = 5 * 60 * 1000;
const REMOTE_FETCH_TIMEOUT_MS = 5000;

/**
 * Parses and validates a JWKS document (public keys only). Throws OidcConfigError
 * on any malformed input — callers fail closed at startup for a bad inline JWKS
 * instead of silently accepting no keys. No key material is echoed in messages.
 */
export function parseJwks(jwksJson: string): readonly ParsedJwk[] {
  let doc: unknown;
  try {
    doc = JSON.parse(jwksJson) as unknown;
  } catch {
    throw new OidcConfigError("OIDC_JWKS_JSON is not valid JSON");
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    throw new OidcConfigError("OIDC_JWKS_JSON must be a JWKS object with a keys array");
  }
  const rawKeys = (doc as Record<string, unknown>).keys;
  if (!Array.isArray(rawKeys) || rawKeys.length === 0 || rawKeys.length > MAX_JWKS_KEYS) {
    throw new OidcConfigError("OIDC_JWKS_JSON must contain between 1 and 32 keys");
  }
  const parsed: ParsedJwk[] = [];
  for (const raw of rawKeys) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new OidcConfigError("OIDC_JWKS_JSON contains a malformed key");
    }
    const jwk = raw as Record<string, unknown>;
    // Public keys only: any private component is a misconfiguration, never silently used.
    if (["d", "p", "q", "dp", "dq", "qi", "k", "oth"].some((name) => name in jwk)) {
      throw new OidcConfigError("OIDC_JWKS_JSON must contain public keys only");
    }
    if (jwk.use !== undefined && jwk.use !== "sig") {
      throw new OidcConfigError("OIDC_JWKS_JSON contains a key not marked for signing");
    }
    const kid = typeof jwk.kid === "string" && jwk.kid.length > 0 ? jwk.kid : undefined;
    let key: KeyObject;
    try {
      if (jwk.kty === "RSA") {
        if (typeof jwk.n !== "string" || jwk.n.length === 0 || typeof jwk.e !== "string" || jwk.e.length === 0) {
          throw new Error("rsa");
        }
        key = createPublicKey({ key: jwk as never, format: "jwk" });
      } else if (jwk.kty === "EC") {
        if (
          jwk.crv !== "P-256" ||
          typeof jwk.x !== "string" ||
          jwk.x.length === 0 ||
          typeof jwk.y !== "string" ||
          jwk.y.length === 0
        ) {
          throw new Error("ec");
        }
        key = createPublicKey({ key: jwk as never, format: "jwk" });
      } else {
        throw new Error("kty");
      }
    } catch {
      throw new OidcConfigError("OIDC_JWKS_JSON contains an unsupported or malformed public key");
    }
    parsed.push({ kid, kty: jwk.kty, key });
  }
  return parsed;
}

function normalizeIssuer(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

function isSecureUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const loopback =
      url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1" || url.hostname === "[::1]";
    return (
      url.username.length === 0 &&
      url.password.length === 0 &&
      url.search.length === 0 &&
      url.hash.length === 0 &&
      (url.protocol === "https:" || (url.protocol === "http:" && loopback))
    );
  } catch {
    return false;
  }
}

/**
 * Verifies OIDC RS256/ES256 bearer tokens against JWKS keys from either an inline
 * `OIDC_JWKS_JSON` document (parsed eagerly in the constructor — a bad inline JWKS
 * refuses construction, i.e. startup) or, when only an issuer URL is configured,
 * discovered via `{issuer}/.well-known/openid-configuration` -> `jwks_uri`
 * (cached 5 minutes, refreshed once on an unknown `kid` for key rotation).
 * Every failure is the one generic 401; fetch/parse failures fail closed.
 */
export class OidcVerifier {
  readonly #issuer: string;
  readonly #audience?: string;
  readonly #inlineKeys: readonly ParsedJwk[] | undefined;
  readonly #issuerUrl: string | undefined;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  #cache: { readonly keys: readonly ParsedJwk[]; readonly fetchedAt: number } | undefined;
  #inflight: Promise<readonly ParsedJwk[]> | undefined;

  constructor(options: OidcVerifierOptions) {
    const issuer = normalizeIssuer(options.issuer ?? "");
    if (issuer.length === 0) throw new OidcConfigError("OIDC issuer must not be blank");
    const audience = options.audience?.trim() ?? "";
    this.#issuer = issuer;
    this.#audience = audience.length > 0 ? audience : undefined;
    const jwksJson = options.jwksJson?.trim() ?? "";
    this.#inlineKeys = jwksJson.length > 0 ? parseJwks(jwksJson) : undefined;
    const issuerUrl = options.issuerUrl === undefined ? "" : normalizeIssuer(options.issuerUrl);
    if (this.#inlineKeys === undefined && issuerUrl.length === 0) {
      throw new OidcConfigError("OIDC requires OIDC_JWKS_JSON or OIDC_ISSUER_URL");
    }
    if (issuerUrl.length > 0 && !isSecureUrl(issuerUrl)) {
      throw new OidcConfigError("OIDC_ISSUER_URL must be an absolute https endpoint (loopback http allowed)");
    }
    this.#issuerUrl = issuerUrl.length > 0 ? issuerUrl : undefined;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? (() => Date.now());
  }

  async #fetchJson(url: string): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REMOTE_FETCH_TIMEOUT_MS);
    try {
      const response = await this.#fetch(url, { signal: controller.signal, headers: { accept: "application/json" } });
      if (!response.ok) throw unauthenticated("malformed");
      return (await response.json()) as unknown;
    } catch (error) {
      if (error instanceof UnauthenticatedError) throw error;
      throw unauthenticated("malformed");
    } finally {
      clearTimeout(timer);
    }
  }

  async #loadRemoteKeys(force: boolean): Promise<readonly ParsedJwk[]> {
    const cached = this.#cache;
    if (!force && cached !== undefined && this.#now() - cached.fetchedAt < REMOTE_JWKS_TTL_MS) return cached.keys;
    if (!force && this.#inflight !== undefined) return this.#inflight;
    const loading = (async () => {
      const issuerUrl = this.#issuerUrl;
      if (issuerUrl === undefined) throw unauthenticated("malformed");
      const discovery = await this.#fetchJson(`${issuerUrl}/.well-known/openid-configuration`);
      if (typeof discovery !== "object" || discovery === null || Array.isArray(discovery)) {
        throw unauthenticated("malformed");
      }
      const jwksUri = (discovery as Record<string, unknown>).jwks_uri;
      if (typeof jwksUri !== "string" || !isSecureUrl(jwksUri)) throw unauthenticated("malformed");
      const jwksDoc = await this.#fetchJson(jwksUri);
      let keys: readonly ParsedJwk[];
      try {
        keys = parseJwks(JSON.stringify(jwksDoc));
      } catch {
        throw unauthenticated("malformed");
      }
      this.#cache = { keys, fetchedAt: this.#now() };
      return keys;
    })();
    this.#inflight = loading;
    try {
      return await loading;
    } finally {
      if (this.#inflight === loading) this.#inflight = undefined;
    }
  }

  async #keysFor(kid: string | undefined, alg: string, forceRefresh: boolean): Promise<readonly ParsedJwk[]> {
    const wantedKty = alg === "RS256" ? "RSA" : "EC";
    const pick = (keys: readonly ParsedJwk[]): readonly ParsedJwk[] => {
      const typed = keys.filter((candidate) => candidate.kty === wantedKty);
      if (kid !== undefined) return typed.filter((candidate) => candidate.kid === kid);
      return typed;
    };
    if (this.#inlineKeys !== undefined) return pick(this.#inlineKeys);
    const keys = await this.#loadRemoteKeys(forceRefresh);
    const picked = pick(keys);
    if (picked.length === 0 && kid !== undefined && !forceRefresh) {
      return pick(await this.#loadRemoteKeys(true));
    }
    return picked;
  }

  /** Verifies one OIDC token (no `Bearer ` prefix). Claims are never logged or retained. */
  async verifyToken(token: string): Promise<Record<string, unknown>> {
    const segments = token.split(".");
    if (segments.length !== 3) throw unauthenticated();
    const [headerSegment, payloadSegment, signatureSegment] = segments as [string, string, string];
    const header = parseObject(decodeSegment(headerSegment));
    const alg = header.alg;
    if (alg !== "RS256" && alg !== "ES256") throw unauthenticated();
    if (header.typ !== undefined && header.typ !== "JWT" && header.typ !== "at+jwt") throw unauthenticated();
    const kid = typeof header.kid === "string" && header.kid.length > 0 ? header.kid : undefined;
    const payload = parseObject(decodeSegment(payloadSegment));
    const nowSeconds = Math.floor(this.#now() / 1000);
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSeconds) {
      throw unauthenticated("expired");
    }
    if (typeof payload.iss !== "string" || normalizeIssuer(payload.iss) !== this.#issuer) {
      throw unauthenticated("wrong_issuer");
    }
    if (
      payload.nbf !== undefined &&
      (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf) || payload.nbf > nowSeconds)
    ) {
      throw unauthenticated("malformed");
    }
    if (this.#audience !== undefined) {
      const aud = payload.aud;
      const audienceOk =
        typeof aud === "string" ? aud === this.#audience : Array.isArray(aud) && aud.includes(this.#audience);
      if (!audienceOk) throw unauthenticated("malformed");
    }
    const signature = decodeSegment(signatureSegment);
    const data = Buffer.from(`${headerSegment}.${payloadSegment}`, "utf8");
    const candidates = await this.#keysFor(kid, alg, false);
    for (const candidate of candidates) {
      let valid = false;
      try {
        valid =
          alg === "RS256"
            ? cryptoVerify(
                "RSA-SHA256",
                data,
                { key: candidate.key, padding: constants.RSA_PKCS1_PADDING },
                signature,
              )
            : cryptoVerify("SHA256", data, { key: candidate.key, dsaEncoding: "ieee-p1363" }, signature);
      } catch {
        valid = false;
      }
      if (valid) return payload;
    }
    throw unauthenticated("bad_signature");
  }
}

export interface BearerTokenVerification {
  readonly claims: Record<string, unknown>;
  /** True when the token verified via the OIDC/JWKS path (claim mapping then applies). */
  readonly oidc: boolean;
}

/**
 * Routes a bearer token by its `alg` header: HS256 -> the shared-secret path
 * (unchanged), RS256/ES256 -> the OIDC verifier when configured. An asymmetric
 * token with no OIDC verifier, or any other alg, is the generic 401 — there is
 * no fallback from a failed asymmetric verification to the shared secret, and
 * no HMAC verification against a public key (no alg confusion).
 */
export async function verifyBearerToken(
  c: Context,
  options: JwtVerificationOptions & { readonly oidcVerifier?: OidcVerifier | null },
): Promise<BearerTokenVerification> {
  const authorization = c.req.header("Authorization")?.trim() ?? "";
  const parts = authorization.split(/\s+/);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== "bearer") throw unauthenticated();
  const token = parts[1] ?? "";
  const segments = token.split(".");
  if (segments.length !== 3 || segments[0] === undefined) throw unauthenticated();
  const header = parseObject(decodeSegment(segments[0]));
  if (header.alg === "HS256") {
    return { claims: verifyBearerJwt(c, options), oidc: false };
  }
  if ((header.alg === "RS256" || header.alg === "ES256") && options.oidcVerifier != null) {
    return { claims: await options.oidcVerifier.verifyToken(token), oidc: true };
  }
  throw unauthenticated();
}

/** Creates synthetic HS256 tokens for tests only; production callers use their identity provider. */
export function signJwtForTests(options: TestJwtOptions): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: options.issuer ?? "sancho",
      exp: options.expiresAt ?? Math.floor(Date.now() / 1000) + 300,
      sub: options.subjectId ?? "synthetic-subject",
      organizationId: options.organizationId ?? "org-a",
      roles: options.roles ?? ["patient"],
      ...options.claims,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", options.secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}
