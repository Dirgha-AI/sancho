import { isSecureEndpoint } from "../config.js";

/**
 * ABDM M1 adapter skeleton (R5): ABHA create/verify transport plus HFR/HPR
 * lookup transport against the NHA sandbox, config-gated and fail-closed.
 *
 * Sources read 2026-12-13 (official NHA developer portal):
 * - https://docs.abdm.gov.in/docs/hiecm/v3/getting-started/sandbox (sandbox
 *   credentials are issued after Health Tech Committee approval; gateway base
 *   `https://dev.abdm.gov.in` with header `X-CM-ID: sbx`; ABHA service base
 *   `https://abhasbx.abdm.gov.in/abha/api/v3/`)
 * - https://docs.abdm.gov.in/docs/hiecm/v3/api/m1 (M1 endpoints, Postman
 *   collection `hiecm-m1.postman_collection.json`)
 * - https://docs.abdm.gov.in/docs/hiecm/v3/api/m4 and the NHPR registry pages
 *   (HPR/HFR sandbox base `https://apihspsbx.abdm.gov.in/v4/int/`, bearer
 *   token; Postman collection `hiecm-m4.postman_collection.json`)
 *
 * What this skeleton does: establishes a gateway session token with the
 * owner-issued sandbox client credentials (POST
 * `/api/hiecm/gateway/v3/sessions`, `grantType=client_credentials`), then
 * performs the four named calls (ABHA enrol-by-Aadhaar, ABHA login/verify
 * OTP, HPR search by HPID, HFR facility search by facility ID) with the
 * headers those references publish.
 *
 * What it deliberately does NOT do (owner/integrator steps before any live
 * sandbox use): the OTP-request steps that precede create/verify, RSA
 * encryption of Aadhaar/mobile/OTP values with the ABDM public certificate
 * (`GET /v3/profile/public-certificate`), the ABHA consent screen, ABHA
 * address suggestions/claiming, the `login/verify/user` X-token selection
 * step, callback handling (M2/M3), and every HFR/HPR onboarding write (M4).
 * Callers supply already-encrypted OTP values; this module never sees a raw
 * Aadhaar number or OTP, and it never parses or returns profile PII from
 * registry responses (lookups report `found` only).
 *
 * Fail-closed contract: without owner sandbox credentials (and without an
 * injected access-token provider) every operation throws
 * `AbdmUnconfiguredError` naming the missing env vars — before any fetch.
 * Credentials and tokens are never logged, never included in error messages,
 * and never returned to callers. No route or UI in the server uses this
 * module yet; it is inert until an embedder wires it.
 */

/** Env var carrying the owner-issued ABDM sandbox client ID. A credential: presence only, never stored in ApiConfig. */
export const ABDM_CLIENT_ID_ENV = "ABDM_CLIENT_ID" as const;
/** Env var carrying the owner-issued ABDM sandbox client secret. A credential: never logged or echoed. */
export const ABDM_CLIENT_SECRET_ENV = "ABDM_CLIENT_SECRET" as const;
/** Optional ABDM gateway base-URL override (no credentials, query or fragment). Defaults to the published sandbox gateway. */
export const ABDM_GATEWAY_URL_ENV = "ABDM_GATEWAY_URL" as const;
/** Optional ABHA service base-URL override. Defaults to the published sandbox ABHA host. */
export const ABDM_ABHA_URL_ENV = "ABDM_ABHA_URL" as const;
/** Optional HPR/HFR (NHPR v4) base-URL override. Defaults to the published sandbox NHPR host. */
export const ABDM_HPR_URL_ENV = "ABDM_HPR_URL" as const;
/** Optional consent-manager suffix sent as `X-CM-ID` on the session call. Defaults to `sbx` (sandbox). */
export const ABDM_CM_ID_ENV = "ABDM_CM_ID" as const;

/** Published sandbox bases (docs.abdm.gov.in, read 2026-12-13). Credentials have no defaults — ever. */
export const ABDM_SANDBOX_DEFAULTS = Object.freeze({
  gatewayUrl: "https://dev.abdm.gov.in",
  abhaUrl: "https://abhasbx.abdm.gov.in",
  hprUrl: "https://apihspsbx.abdm.gov.in/v4/int",
  cmId: "sbx",
} as const);

const REQUEST_TIMEOUT_MS = 15_000;
/** Renew the cached session token this long before its stated expiry. */
const TOKEN_EXPIRY_MARGIN_MS = 30_000;

export class AbdmConfigError extends Error {
  readonly code = "abdm_config_invalid" as const;
  constructor(readonly envName: string) {
    super(`${envName} must be an absolute https endpoint without credentials, query or fragment (loopback http allowed)`);
    this.name = "AbdmConfigError";
  }
}

export class AbdmUnconfiguredError extends Error {
  readonly code = "abdm_unconfigured" as const;
  constructor(readonly missing: readonly string[]) {
    super(`ABDM adapter is unconfigured; missing ${missing.join(", ")} (set owner-issued sandbox credentials or inject an access-token provider)`);
    this.name = "AbdmUnconfiguredError";
  }
}

export class AbdmValidationError extends Error {
  readonly code = "abdm_validation_failed" as const;
  constructor(readonly field: string) {
    super(`ABDM input field ${field} must be a non-blank string`);
    this.name = "AbdmValidationError";
  }
}

/** HTTP failure carrying only the status and operation name — never a response body (bodies can carry identifiers). */
export class AbdmHttpError extends Error {
  readonly code = "abdm_http_failed" as const;
  constructor(
    readonly status: number,
    readonly operation: string,
  ) {
    super(`ABDM ${operation} failed with HTTP ${status}`);
    this.name = "AbdmHttpError";
  }
}

/** A 2xx answer that does not match the documented shape. Carries a reason enum only. */
export class AbdmProtocolError extends Error {
  readonly code = "abdm_protocol_failed" as const;
  constructor(readonly reason: string) {
    super(`ABDM protocol failure: ${reason}`);
    this.name = "AbdmProtocolError";
  }
}

/** Transport failure. The underlying error message is discarded: it can embed URLs, and this module never echoes values. */
export class AbdmTransportError extends Error {
  readonly code = "abdm_transport_failed" as const;
  constructor() {
    super("ABDM request failed before a response was received");
    this.name = "AbdmTransportError";
  }
}

export interface ResolvedAbdmConfig {
  /** Owner-issued client ID, trimmed. Handle like any credential: never log. */
  readonly clientId: string;
  /** Owner-issued client secret, trimmed. Handle like any credential: never log. */
  readonly clientSecret: string;
  readonly gatewayUrl: string;
  readonly abhaUrl: string;
  readonly hprUrl: string;
  readonly cmId: string;
  /** Env-var names that must still be supplied before the session call can run. Names only. */
  readonly missingCredentials: readonly string[];
}

function secureBaseUrl(env: Readonly<Record<string, string | undefined>>, name: string, fallback: string): string {
  const raw = (env[name] ?? "").trim();
  if (raw === "") return fallback;
  if (!isSecureEndpoint(raw)) throw new AbdmConfigError(name);
  return raw.replace(/\/+$/, "");
}

/** Env names still required for the gateway session call. Whitespace-only counts as missing, matching the provider factory. */
export function abdmMissingCredentials(env: Readonly<Record<string, string | undefined>>): readonly string[] {
  const missing: string[] = [];
  if ((env[ABDM_CLIENT_ID_ENV] ?? "").trim() === "") missing.push(ABDM_CLIENT_ID_ENV);
  if ((env[ABDM_CLIENT_SECRET_ENV] ?? "").trim() === "") missing.push(ABDM_CLIENT_SECRET_ENV);
  return missing;
}

/**
 * Resolves adapter configuration from an env-like object. Base URLs fall back
 * to the published sandbox hosts; an invalid override throws `AbdmConfigError`
 * naming the env var (never its value). Credentials are trimmed; callers must
 * treat the result as secret-bearing and never serialize it whole.
 */
export function resolveAbdmConfig(env: Readonly<Record<string, string | undefined>>): ResolvedAbdmConfig {
  const cmId = (env[ABDM_CM_ID_ENV] ?? "").trim() || ABDM_SANDBOX_DEFAULTS.cmId;
  return {
    clientId: (env[ABDM_CLIENT_ID_ENV] ?? "").trim(),
    clientSecret: (env[ABDM_CLIENT_SECRET_ENV] ?? "").trim(),
    gatewayUrl: secureBaseUrl(env, ABDM_GATEWAY_URL_ENV, ABDM_SANDBOX_DEFAULTS.gatewayUrl),
    abhaUrl: secureBaseUrl(env, ABDM_ABHA_URL_ENV, ABDM_SANDBOX_DEFAULTS.abhaUrl),
    hprUrl: secureBaseUrl(env, ABDM_HPR_URL_ENV, ABDM_SANDBOX_DEFAULTS.hprUrl),
    cmId,
    missingCredentials: abdmMissingCredentials(env),
  };
}

export interface CreateAbhaByAadhaarOtpInput {
  /** Transaction ID from the preceding OTP-request step (not implemented here). */
  readonly txnId: string;
  /** OTP value already RSA-encrypted with the ABDM public certificate by the caller. Never sent raw by this module. */
  readonly encryptedOtpValue: string;
  /** Communication mobile number, as sent in the `otp.mobile` field of the published enrolment body. */
  readonly mobileNumber: string;
  /** Consent block code. Defaults to the published `abha-enrollment`. */
  readonly consentCode?: string;
  /** Consent block version. Defaults to the published `1.4`. */
  readonly consentVersion?: string;
  readonly signal?: AbortSignal;
}

export interface CreateAbhaResult {
  /** ABHA number when the enrolment answer carries one (`ABHAProfile.ABHANumber`, or top-level `healthIdNumber`). Identifiers only — no profile fields are returned. */
  readonly abhaNumber?: string;
  /** `isNew` from the enrolment answer when present; false means the Aadhaar already had an ABHA. */
  readonly isNew?: boolean;
}

export interface VerifyAbhaOtpInput {
  /** Transaction ID from the preceding OTP-request step (not implemented here). */
  readonly txnId: string;
  /** OTP value already RSA-encrypted with the ABDM public certificate by the caller. */
  readonly encryptedOtpValue: string;
  /** Scope array. Defaults to the published mobile-login `["abha-login", "mobile-verify"]`; must match the OTP-request scope. */
  readonly scope?: readonly string[];
  readonly signal?: AbortSignal;
}

export interface VerifyAbhaOtpResult {
  readonly ok: true;
  /** Transaction ID echoed in the verify answer, when present. Tokens in the answer are never returned. */
  readonly txnId?: string;
  /** How many accounts the answer lists for the verified identifier. Account details are never returned. */
  readonly accountCount: number;
}

export interface AbdmLookupResult {
  readonly found: boolean;
}

export interface AbdmAdapter {
  /** POST `/abha/api/v3/enrollment/enrol/byAadhaar` (ABHA create, Aadhaar-OTP branch). */
  createAbhaByAadhaarOtp(input: CreateAbhaByAadhaarOtpInput): Promise<CreateAbhaResult>;
  /** POST `/abha/api/v3/profile/login/verify` (ABHA verify, OTP branch). The follow-up `verify/user` X-token step is not implemented. */
  verifyAbhaOtp(input: VerifyAbhaOtpInput): Promise<VerifyAbhaOtpResult>;
  /** GET `/v1/search/searchByHprId/:hprId` on the NHPR sandbox base. Reports existence only. */
  lookupProfessionalByHprId(hprId: string, options?: { readonly signal?: AbortSignal }): Promise<AbdmLookupResult>;
  /** POST `/FacilityManagement/v1.5/facility/search` on the NHPR sandbox base, filtered by facility ID. Reports existence only. */
  lookupFacilityByFacilityId(facilityId: string, options?: { readonly signal?: AbortSignal }): Promise<AbdmLookupResult>;
}

export interface AbdmAdapterOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof fetch;
  /**
   * Owner/embedder access-token supplier. When supplied it replaces the
   * gateway session call entirely (client credentials are then not required)
   * and its return value is used as the bearer token, uncached.
   */
  readonly getAccessToken?: () => Promise<string>;
  /** Clock override for tests. */
  readonly now?: () => Date;
  /** REQUEST-ID generator override for tests. */
  readonly uuid?: () => string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Rejects a blank input value, naming only the field. Shared by the M1-M4 adapter modules. */
export function requireNonBlank(value: string, field: string): string {
  if (value.trim() === "") throw new AbdmValidationError(field);
  return value;
}

/**
 * Builds the skeleton adapter. Construction resolves and validates base-URL
 * env overrides (throwing `AbdmConfigError`); credential presence is checked
 * per operation so an unconfigured adapter fails closed at call time with the
 * missing env names, before any fetch.
 */
export function createAbdmAdapter(options: AbdmAdapterOptions = {}): AbdmAdapter {
  const config = resolveAbdmConfig(options.env ?? process.env);
  const doFetch = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  const uuid = options.uuid ?? (() => globalThis.crypto.randomUUID());
  const tokenProvider = options.getAccessToken;

  let cachedToken: { readonly token: string; readonly expiresAtMs: number } | undefined;
  let inflightToken: Promise<string> | undefined;

  function assertConfigured(): void {
    if (tokenProvider !== undefined) return;
    if (config.missingCredentials.length > 0) throw new AbdmUnconfiguredError(config.missingCredentials);
  }

  async function fetchSessionToken(): Promise<string> {
    let response: Response;
    try {
      response = await doFetch(`${config.gatewayUrl}/api/hiecm/gateway/v3/sessions`, {
        method: "POST",
        headers: {
          "REQUEST-ID": uuid(),
          TIMESTAMP: now().toISOString(),
          "X-CM-ID": config.cmId,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          clientId: config.clientId,
          clientSecret: config.clientSecret,
          grantType: "client_credentials",
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new AbdmTransportError();
    }
    if (!response.ok) throw new AbdmHttpError(response.status, "gateway_session");
    let body: unknown;
    try {
      body = (await response.json()) as unknown;
    } catch {
      throw new AbdmProtocolError("gateway_session_unparseable_response");
    }
    if (!isRecord(body)) throw new AbdmProtocolError("gateway_session_unparseable_response");
    const accessToken = stringField(body, "accessToken");
    if (accessToken === undefined) throw new AbdmProtocolError("gateway_session_missing_access_token");
    const expiresIn = body.expiresIn;
    if (typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0) {
      cachedToken = { token: accessToken, expiresAtMs: now().getTime() + expiresIn * 1000 - TOKEN_EXPIRY_MARGIN_MS };
    } else {
      cachedToken = undefined;
    }
    return accessToken;
  }

  async function ensureToken(): Promise<string> {
    if (tokenProvider !== undefined) {
      const token = await tokenProvider();
      if (token.trim() === "") throw new AbdmProtocolError("access_token_provider_empty");
      return token;
    }
    if (cachedToken !== undefined && now().getTime() < cachedToken.expiresAtMs) return cachedToken.token;
    inflightToken ??= fetchSessionToken().finally(() => {
      inflightToken = undefined;
    });
    return inflightToken;
  }

  async function callJson(
    operation: string,
    url: string,
    init: { readonly method: string; readonly body?: unknown; readonly signal?: AbortSignal; readonly transactionHeaders?: boolean },
  ): Promise<unknown> {
    const token = await ensureToken();
    let response: Response;
    try {
      response = await doFetch(url, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(init.transactionHeaders === true
            ? { "REQUEST-ID": uuid(), TIMESTAMP: now().toISOString() }
            : {}),
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new AbdmTransportError();
    }
    if (!response.ok) throw new AbdmHttpError(response.status, operation);
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new AbdmProtocolError(`${operation}_unparseable_response`);
    }
  }

  async function callForExistence(
    operation: string,
    url: string,
    init: { readonly method: string; readonly body?: unknown; readonly signal?: AbortSignal },
  ): Promise<AbdmLookupResult> {
    const token = await ensureToken();
    let response: Response;
    try {
      response = await doFetch(url, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new AbdmTransportError();
    }
    if (response.status === 404) return { found: false };
    if (!response.ok) throw new AbdmHttpError(response.status, operation);
    // Existence only: registry bodies carry professional/facility PII, which
    // this skeleton intentionally never parses, returns, or logs.
    return { found: true };
  }

  return {
    async createAbhaByAadhaarOtp(input) {
      assertConfigured();
      const txnId = requireNonBlank(input.txnId, "txnId");
      const encryptedOtpValue = requireNonBlank(input.encryptedOtpValue, "encryptedOtpValue");
      const mobileNumber = requireNonBlank(input.mobileNumber, "mobileNumber");
      const body = await callJson("abha_create", `${config.abhaUrl}/abha/api/v3/enrollment/enrol/byAadhaar`, {
        method: "POST",
        transactionHeaders: true,
        signal: input.signal,
        body: {
          authData: {
            authMethods: ["otp"],
            otp: { txnId, otpValue: encryptedOtpValue, mobile: mobileNumber },
          },
          consent: {
            code: (input.consentCode ?? "").trim() || "abha-enrollment",
            version: (input.consentVersion ?? "").trim() || "1.4",
          },
        },
      });
      if (!isRecord(body)) throw new AbdmProtocolError("abha_create_unparseable_response");
      const profile = isRecord(body.ABHAProfile) ? body.ABHAProfile : undefined;
      const abhaNumber =
        (profile !== undefined ? stringField(profile, "ABHANumber") : undefined) ?? stringField(body, "healthIdNumber");
      const isNew = typeof body.isNew === "boolean" ? body.isNew : undefined;
      return {
        ...(abhaNumber !== undefined ? { abhaNumber } : {}),
        ...(isNew !== undefined ? { isNew } : {}),
      };
    },

    async verifyAbhaOtp(input) {
      assertConfigured();
      const txnId = requireNonBlank(input.txnId, "txnId");
      const encryptedOtpValue = requireNonBlank(input.encryptedOtpValue, "encryptedOtpValue");
      const scope = input.scope !== undefined && input.scope.length > 0 ? [...input.scope] : ["abha-login", "mobile-verify"];
      const body = await callJson("abha_verify", `${config.abhaUrl}/abha/api/v3/profile/login/verify`, {
        method: "POST",
        transactionHeaders: true,
        signal: input.signal,
        body: {
          scope,
          authData: {
            authMethods: ["otp"],
            otp: { txnId, otpValue: encryptedOtpValue },
          },
        },
      });
      if (!isRecord(body)) throw new AbdmProtocolError("abha_verify_unparseable_response");
      const responseTxnId = stringField(body, "txnId");
      return {
        ok: true as const,
        ...(responseTxnId !== undefined ? { txnId: responseTxnId } : {}),
        accountCount: Array.isArray(body.accounts) ? body.accounts.length : 0,
      };
    },

    async lookupProfessionalByHprId(hprId, lookupOptions) {
      assertConfigured();
      const id = requireNonBlank(hprId, "hprId");
      return callForExistence(
        "hpr_lookup",
        `${config.hprUrl}/v1/search/searchByHprId/${encodeURIComponent(id)}`,
        { method: "GET", signal: lookupOptions?.signal },
      );
    },

    async lookupFacilityByFacilityId(facilityId, lookupOptions) {
      assertConfigured();
      const id = requireNonBlank(facilityId, "facilityId");
      return callForExistence("hfr_lookup", `${config.hprUrl}/FacilityManagement/v1.5/facility/search`, {
        method: "POST",
        signal: lookupOptions?.signal,
        // Subset of the published facility-search body, filtered to one facility ID.
        body: { facilityId: id, page: 1, resultsPerPage: 1 },
      });
    },
  };
}
