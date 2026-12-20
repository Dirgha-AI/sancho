import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";
import {
  clientAllowsScopes,
  type SmartClient,
  type SmartLaunchContext,
} from "./config.js";
import {
  hasPatientPermission,
  hasScope,
  parseSmartScopes,
  scopesCoveredBy,
  SmartScopeError,
  type ParsedSmartScope,
} from "./scopes.js";

export interface SmartServiceOptions {
  readonly issuer: string;
  readonly fhirBaseUrl: string;
  readonly clients: readonly SmartClient[];
  readonly launchContexts?: Readonly<Record<string, SmartLaunchContext>>;
  readonly standalonePatientId?: string;
  readonly now?: () => number;
  readonly accessTokenTtlSeconds?: number;
  readonly refreshTokenTtlMs?: number;
  readonly authorizationCodeTtlMs?: number;
}

interface GrantContext {
  readonly clientId: string;
  readonly patient: string;
  readonly encounter?: string;
  readonly fhirUser?: string;
  readonly organizationId?: string;
  readonly scopes: string;
}

interface AuthCodeRecord extends GrantContext {
  readonly redirectUri: string;
  readonly codeChallenge?: string;
  readonly expiresAtMs: number;
}

interface RefreshRecord extends GrantContext {
  readonly expiresAtMs: number;
}

interface AccessRecord extends GrantContext {
  readonly jti: string;
  readonly expiresAtMs: number;
}

export interface SmartAccess {
  readonly clientId: string;
  readonly patient: string;
  readonly encounter?: string;
  readonly fhirUser?: string;
  readonly organizationId?: string;
  readonly scopes: string;
  readonly parsedScopes: readonly ParsedSmartScope[];
  readonly jti: string;
  readonly expiresAtMs: number;
}

export type AuthorizeResult =
  | { readonly kind: "redirect"; readonly location: string }
  | { readonly kind: "error"; readonly status: 400; readonly error: string };

export interface TokenResult {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

export interface SmartTokenClaims {
  readonly iss: string;
  readonly aud: string;
  readonly sub: string;
  readonly iat: number;
  readonly exp: number;
  readonly jti: string;
  readonly scope: string;
  readonly patient: string;
  readonly encounter?: string;
    readonly fhirUser?: string;
  readonly organizationId?: string;
  readonly client_id: string;
  readonly token_use: "smart";
}

const DEFAULT_ACCESS_TTL_SECONDS = 300;
const DEFAULT_REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_CODE_TTL_MS = 5 * 60 * 1000;
const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/u;
const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43,128}$/u;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sha256Base64Url(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

function decodeSegment(segment: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]+$/u.test(segment) || segment.length % 4 === 1) return undefined;
  const bytes = Buffer.from(segment, "base64url");
  if (bytes.toString("base64url") !== segment) return undefined;
  return bytes;
}

function parseObject(bytes: Buffer): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(bytes.toString("utf8")) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    return value as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function sameSecret(supplied: string, expected: string): boolean {
  const a = Buffer.from(supplied, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function redirectWith(redirectUri: string, params: Readonly<Record<string, string | undefined>>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return url.toString();
}

/**
 * In-process SMART App Launch 2.x authorization server + launch-context
 * holder. Tokens are ES256 JWTs signed with an ephemeral per-process key
 * (JWKS exposed); refresh tokens are opaque and rotate on every use. All
 * state is in memory in this build (honest limit: not durable across restarts).
 */
export class SmartService {
  readonly #issuer: string;
  readonly #fhirBaseUrl: string;
  readonly #clients = new Map<string, SmartClient>();
  readonly #launchContexts: Readonly<Record<string, SmartLaunchContext>>;
  readonly #standalonePatientId: string;
  readonly #now: () => number;
  readonly #accessTtlSeconds: number;
  readonly #refreshTtlMs: number;
  readonly #codeTtlMs: number;
  readonly #privateKey: KeyObject;
  readonly #publicKey: KeyObject;
  readonly #publicJwk: Record<string, unknown>;
  readonly #kid = "sancho-smart-1";
  readonly #codes = new Map<string, AuthCodeRecord>();
  readonly #refresh = new Map<string, RefreshRecord>();
  readonly #access = new Map<string, AccessRecord>();

  constructor(options: SmartServiceOptions) {
    this.#issuer = options.issuer.replace(/\/+$/u, "");
    this.#fhirBaseUrl = options.fhirBaseUrl.replace(/\/+$/u, "");
    for (const client of options.clients) this.#clients.set(client.clientId, client);
    this.#launchContexts = options.launchContexts ?? {};
    this.#standalonePatientId = options.standalonePatientId?.trim() || "synthetic-patient-1";
    this.#now = options.now ?? (() => Date.now());
    this.#accessTtlSeconds = options.accessTokenTtlSeconds ?? DEFAULT_ACCESS_TTL_SECONDS;
    this.#refreshTtlMs = options.refreshTokenTtlMs ?? DEFAULT_REFRESH_TTL_MS;
    this.#codeTtlMs = options.authorizationCodeTtlMs ?? DEFAULT_CODE_TTL_MS;
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.#privateKey = pair.privateKey;
    this.#publicKey = pair.publicKey;
    const exported = pair.publicKey.export({ format: "jwk" }) as Record<string, unknown>;
    this.#publicJwk = {
      kty: "EC",
      crv: "P-256",
      x: exported.x,
      y: exported.y,
      kid: this.#kid,
      use: "sig",
      alg: "ES256",
    };
  }

  get issuer(): string {
    return this.#issuer;
  }

  get fhirBaseUrl(): string {
    return this.#fhirBaseUrl;
  }

  get accessTokenTtlSeconds(): number {
    return this.#accessTtlSeconds;
  }

  wellKnown(): Record<string, unknown> {
    return {
      issuer: this.#issuer,
      authorization_endpoint: `${this.#issuer}/v1/smart/authorize`,
      token_endpoint: `${this.#issuer}/v1/smart/token`,
      jwks_uri: `${this.#issuer}/.well-known/jwks.json`,
      scopes_supported: [
        "openid",
        "profile",
        "email",
        "fhirUser",
        "launch",
        "launch/patient",
        "launch/encounter",
        "offline_access",
        "online_access",
        "patient/*.rs",
        "patient/*.read",
        "user/*.rs",
      ],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      capabilities: [
        "launch-ehr",
        "launch-standalone",
        "client-public",
        "client-confidential-symmetric",
        "permission-v2",
        "context-ehr-patient",
        "context-standalone-patient",
        "sso-openid-connect",
      ],
    };
  }

  jwks(): Record<string, unknown> {
    return { keys: [this.#publicJwk] };
  }

  authorize(params: {
    readonly clientId?: string;
    readonly redirectUri?: string;
    readonly responseType?: string;
    readonly scope?: string;
    readonly state?: string;
    readonly aud?: string;
    readonly launch?: string;
    readonly codeChallenge?: string;
    readonly codeChallengeMethod?: string;
  }): AuthorizeResult {
    const client = params.clientId === undefined ? undefined : this.#clients.get(params.clientId);
    if (client === undefined) return { kind: "error", status: 400, error: "invalid_client" };
    const redirectUri = params.redirectUri;
    if (redirectUri === undefined || !client.redirectUris.includes(redirectUri)) {
      return { kind: "error", status: 400, error: "invalid_request" };
    }
    const state = params.state?.trim() ?? "";
    if (state.length === 0 || state.length > 512) return { kind: "error", status: 400, error: "invalid_request" };
    const fail = (error: string): AuthorizeResult => ({
      kind: "redirect",
      location: redirectWith(redirectUri, { error, state }),
    });
    if (params.responseType !== "code") return fail("unsupported_response_type");
    if (params.aud === undefined || params.aud.replace(/\/+$/u, "") !== this.#fhirBaseUrl) {
      return fail("invalid_request");
    }
    let scopes: readonly ParsedSmartScope[];
    try {
      scopes = parseSmartScopes(params.scope);
    } catch (error) {
      if (error instanceof SmartScopeError) return fail("invalid_scope");
      throw error;
    }
    if (!hasScope(scopes, "openid")) return fail("invalid_scope");
    if (!clientAllowsScopes(client, scopes)) return fail("invalid_scope");
    if (hasScope(scopes, "fhirUser") && !hasScope(scopes, "openid")) return fail("invalid_scope");

    const codeChallenge = params.codeChallenge?.trim();
    const method = params.codeChallengeMethod?.trim();
    if (codeChallenge !== undefined) {
      if (method !== "S256" || !PKCE_CHALLENGE.test(codeChallenge)) return fail("invalid_request");
    } else if (!client.confidential) {
      return fail("invalid_request");
    } else if (method !== undefined) {
      return fail("invalid_request");
    }

    const launch = params.launch?.trim();
    const wantsLaunch = hasScope(scopes, "launch");
    const wantsStandalone = hasScope(scopes, "launch/patient");
    let context: { patient: string; encounter?: string; fhirUser?: string; organizationId?: string };
    if (launch !== undefined && launch.length > 0) {
      if (!wantsLaunch || wantsStandalone) return fail("invalid_scope");
      const found = this.#launchContexts[launch];
      if (found === undefined) return fail("invalid_request");
      context = found;
    } else {
      if (wantsLaunch || !wantsStandalone) return fail("invalid_scope");
      context = {
        patient: this.#standalonePatientId,
        fhirUser: `Patient/${this.#standalonePatientId}`,
        ...(client.organizationId === undefined ? {} : { organizationId: client.organizationId }),
      };
    }
    if (context.organizationId === undefined && client.organizationId !== undefined) {
      context = { ...context, organizationId: client.organizationId };
    }
    const code = randomBytes(32).toString("base64url");
    this.#codes.set(sha256Hex(code), {
      clientId: client.clientId,
      redirectUri,
      patient: context.patient,
      ...(context.encounter === undefined ? {} : { encounter: context.encounter }),
      ...(context.fhirUser === undefined ? {} : { fhirUser: context.fhirUser }),
      ...(context.organizationId === undefined ? {} : { organizationId: context.organizationId }),
      scopes: scopes.map((scope) => scope.raw).join(" "),
      ...(codeChallenge === undefined ? {} : { codeChallenge }),
      expiresAtMs: this.#now() + this.#codeTtlMs,
    });
    return { kind: "redirect", location: redirectWith(redirectUri, { code, state }) };
  }

  #authenticateClient(params: {
    readonly authorizationHeader?: string;
    readonly clientId?: string;
    readonly clientSecret?: string;
  }): { readonly client: SmartClient } | { readonly error: TokenResult } {
    let clientId = params.clientId?.trim() ?? "";
    let clientSecret = params.clientSecret ?? "";
    const header = params.authorizationHeader?.trim() ?? "";
    if (header.length > 0) {
      const match = /^Basic\s+([A-Za-z0-9+/=]+)$/iu.exec(header);
      if (match === null) return { error: { status: 401, body: { error: "invalid_client" } } };
      const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
      const separator = decoded.indexOf(":");
      if (separator <= 0) return { error: { status: 401, body: { error: "invalid_client" } } };
      const basicId = decodeURIComponent(decoded.slice(0, separator));
      const basicSecret = decodeURIComponent(decoded.slice(separator + 1));
      if (clientId.length > 0 && clientId !== basicId) {
        return { error: { status: 401, body: { error: "invalid_client" } } };
      }
      clientId = basicId;
      clientSecret = basicSecret;
    }
    const client = this.#clients.get(clientId);
    if (client === undefined) return { error: { status: 401, body: { error: "invalid_client" } } };
    if (client.confidential) {
      if (client.clientSecret === undefined || !sameSecret(clientSecret, client.clientSecret)) {
        return { error: { status: 401, body: { error: "invalid_client" } } };
      }
    } else if (clientSecret.length > 0) {
      return { error: { status: 401, body: { error: "invalid_client" } } };
    }
    return { client };
  }

  #issueAccess(record: GrantContext, scopes: readonly ParsedSmartScope[]): { readonly token: string; readonly expiresIn: number } {
    const nowSeconds = Math.floor(this.#now() / 1000);
    const expiresIn = this.#accessTtlSeconds;
    const jti = randomUUID();
    const fhirUserGranted = hasScope(scopes, "fhirUser");
    const scopeString = scopes.map((scope) => scope.raw).join(" ");
    const claims: Record<string, unknown> = {
      iss: this.#issuer,
      aud: this.#fhirBaseUrl,
      sub: record.fhirUser ?? `Patient/${record.patient}`,
      iat: nowSeconds,
      exp: nowSeconds + expiresIn,
      jti,
      scope: scopeString,
      patient: record.patient,
      ...(record.encounter === undefined ? {} : { encounter: record.encounter }),
      ...(fhirUserGranted && record.fhirUser !== undefined ? { fhirUser: record.fhirUser } : {}),
      ...(record.organizationId === undefined ? {} : { organizationId: record.organizationId }),
      client_id: record.clientId,
      token_use: "smart",
    };
    const header = Buffer.from(JSON.stringify({ alg: "ES256", typ: "at+jwt", kid: this.#kid })).toString("base64url");
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const signature = cryptoSign("SHA256", Buffer.from(`${header}.${payload}`, "utf8"), {
      key: this.#privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    this.#access.set(jti, {
      clientId: record.clientId,
      patient: record.patient,
      ...(record.encounter === undefined ? {} : { encounter: record.encounter }),
      ...(record.fhirUser === undefined ? {} : { fhirUser: record.fhirUser }),
      ...(record.organizationId === undefined ? {} : { organizationId: record.organizationId }),
      scopes: scopeString,
      jti,
      expiresAtMs: this.#now() + expiresIn * 1000,
    });
    return { token: `${header}.${payload}.${signature}`, expiresIn };
  }

  #issueRefresh(record: GrantContext, scopes: readonly ParsedSmartScope[]): string {
    const token = `rt_${randomBytes(32).toString("base64url")}`;
    this.#refresh.set(sha256Hex(token), {
      ...record,
      scopes: scopes.map((scope) => scope.raw).join(" "),
      expiresAtMs: this.#now() + this.#refreshTtlMs,
    });
    return token;
  }

  #tokenResponse(record: GrantContext, scopes: readonly ParsedSmartScope[], forceRefresh = false): TokenResult {
    const access = this.#issueAccess(record, scopes);
    const wantsRefresh = forceRefresh || hasScope(scopes, "offline_access") || hasScope(scopes, "online_access");
    const body: Record<string, unknown> = {
      access_token: access.token,
      token_type: "Bearer",
      expires_in: access.expiresIn,
      scope: scopes.map((scope) => scope.raw).join(" "),
    };
    if (wantsRefresh) body.refresh_token = this.#issueRefresh(record, scopes);
    return { status: 200, body };
  }

  token(params: {
    readonly grantType?: string;
    readonly code?: string;
    readonly redirectUri?: string;
    readonly clientId?: string;
    readonly clientSecret?: string;
    readonly authorizationHeader?: string;
    readonly codeVerifier?: string;
    readonly refreshToken?: string;
    readonly scope?: string;
  }): TokenResult {
    const auth = this.#authenticateClient(params);
    if ("error" in auth) return auth.error;
    const client = auth.client;
    if (params.grantType === "authorization_code") {
      const code = params.code ?? "";
      if (code.length === 0) return { status: 400, body: { error: "invalid_request" } };
      const key = sha256Hex(code);
      const record = this.#codes.get(key);
      this.#codes.delete(key);
      if (record === undefined || this.#now() >= record.expiresAtMs) {
        return { status: 400, body: { error: "invalid_grant" } };
      }
      if (record.clientId !== client.clientId) return { status: 400, body: { error: "invalid_grant" } };
      if (params.redirectUri !== record.redirectUri) return { status: 400, body: { error: "invalid_grant" } };
      const verifier = params.codeVerifier ?? "";
      if (record.codeChallenge !== undefined) {
        if (!PKCE_VERIFIER.test(verifier) || sha256Base64Url(verifier) !== record.codeChallenge) {
          return { status: 400, body: { error: "invalid_grant" } };
        }
      } else if (client.confidential && verifier.length > 0) {
        return { status: 400, body: { error: "invalid_grant" } };
      }
      const scopes = parseSmartScopes(record.scopes);
      const grant: GrantContext = {
        clientId: record.clientId,
        patient: record.patient,
        ...(record.encounter === undefined ? {} : { encounter: record.encounter }),
        ...(record.fhirUser === undefined ? {} : { fhirUser: record.fhirUser }),
        ...(record.organizationId === undefined ? {} : { organizationId: record.organizationId }),
        scopes: record.scopes,
      };
      return this.#tokenResponse(grant, scopes);
    }
    if (params.grantType === "refresh_token") {
      const token = params.refreshToken ?? "";
      if (token.length === 0) return { status: 400, body: { error: "invalid_request" } };
      const key = sha256Hex(token);
      const record = this.#refresh.get(key);
      if (record === undefined || this.#now() >= record.expiresAtMs) {
        return { status: 400, body: { error: "invalid_grant" } };
      }
      if (record.clientId !== client.clientId) return { status: 400, body: { error: "invalid_grant" } };
      let scopes: readonly ParsedSmartScope[];
      try {
        const original = parseSmartScopes(record.scopes);
        if (params.scope !== undefined && params.scope.trim().length > 0) {
          const requested = parseSmartScopes(params.scope);
          if (!scopesCoveredBy(requested, original)) {
            return { status: 400, body: { error: "invalid_scope" } };
          }
          scopes = requested;
        } else {
          scopes = original;
        }
      } catch (error) {
        if (error instanceof SmartScopeError) return { status: 400, body: { error: "invalid_scope" } };
        throw error;
      }
      // Rotate: the old refresh token is single-use.
      this.#refresh.delete(key);
      const grant: GrantContext = {
        clientId: record.clientId,
        patient: record.patient,
        ...(record.encounter === undefined ? {} : { encounter: record.encounter }),
        ...(record.fhirUser === undefined ? {} : { fhirUser: record.fhirUser }),
        ...(record.organizationId === undefined ? {} : { organizationId: record.organizationId }),
        scopes: scopes.map((scope) => scope.raw).join(" "),
      };
      return this.#tokenResponse(grant, scopes, true);
    }
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }

  verifyAccessToken(token: string): { readonly ok: true; readonly access: SmartAccess } | { readonly ok: false } {
    const segments = token.split(".");
    if (segments.length !== 3) return { ok: false };
    const [headerSegment, payloadSegment, signatureSegment] = segments as [string, string, string];
    const headerBytes = decodeSegment(headerSegment);
    const payloadBytes = decodeSegment(payloadSegment);
    const signature = decodeSegment(signatureSegment);
    if (headerBytes === undefined || payloadBytes === undefined || signature === undefined) return { ok: false };
    const header = parseObject(headerBytes);
    const payload = parseObject(payloadBytes);
    if (header === undefined || payload === undefined) return { ok: false };
    if (header.alg !== "ES256" || header.kid !== this.#kid) return { ok: false };
    const nowSeconds = Math.floor(this.#now() / 1000);
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSeconds) return { ok: false };
    if (payload.iss !== this.#issuer || payload.aud !== this.#fhirBaseUrl) return { ok: false };
    if (typeof payload.jti !== "string" || typeof payload.client_id !== "string") return { ok: false };
    const record = this.#access.get(payload.jti);
    if (record === undefined || this.#now() >= record.expiresAtMs) return { ok: false };
    if (record.clientId !== payload.client_id) return { ok: false };
    let valid = false;
    try {
      valid = cryptoVerify(
        "SHA256",
        Buffer.from(`${headerSegment}.${payloadSegment}`, "utf8"),
        { key: this.#publicKey, dsaEncoding: "ieee-p1363" },
        signature,
      );
    } catch {
      valid = false;
    }
    if (!valid) return { ok: false };
    let parsedScopes: readonly ParsedSmartScope[];
    try {
      parsedScopes = parseSmartScopes(record.scopes);
    } catch {
      return { ok: false };
    }
    return {
      ok: true,
      access: {
        clientId: record.clientId,
        patient: record.patient,
        ...(record.encounter === undefined ? {} : { encounter: record.encounter }),
        ...(record.fhirUser === undefined ? {} : { fhirUser: record.fhirUser }),
        ...(record.organizationId === undefined ? {} : { organizationId: record.organizationId }),
        scopes: record.scopes,
        parsedScopes,
        jti: record.jti,
        expiresAtMs: record.expiresAtMs,
      },
    };
  }

  revokeAccessToken(jti: string): boolean {
    return this.#access.delete(jti);
  }

  launchContext(access: SmartAccess): Record<string, unknown> {
    const fhirUserGranted = hasScope(access.parsedScopes, "fhirUser");
    return {
      patient: access.patient,
      ...(access.encounter === undefined ? {} : { encounter: access.encounter }),
      ...(fhirUserGranted && access.fhirUser !== undefined ? { fhirUser: access.fhirUser } : {}),
      ...(access.organizationId === undefined ? {} : { organizationId: access.organizationId }),
      scope: access.scopes,
      clientId: access.clientId,
      expiresAtISO: new Date(access.expiresAtMs).toISOString(),
    };
  }

  patientResource(id: string): Record<string, unknown> {
    return {
      resourceType: "Patient",
      id,
      active: true,
      identifier: [{ system: "urn:sancho:synthetic", value: id }],
      name: [{ family: "Synthetic", given: ["Patient"] }],
      gender: "unknown",
    };
  }

  canReadPatient(access: SmartAccess, id: string): "ok" | "forbidden" {
    if (access.patient !== id) return "forbidden";
    if (!hasPatientPermission(access.parsedScopes, "Patient", "r")) return "forbidden";
    return "ok";
  }

  canSearchPatient(access: SmartAccess): boolean {
    return hasPatientPermission(access.parsedScopes, "Patient", "s");
  }
}
