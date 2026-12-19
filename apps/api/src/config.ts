import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { canonicalPublicKeyPem } from "@sancho/governance";
import type { CspMode } from "./middleware/security-headers.js";
import { OidcConfigError, parseJwks } from "./middleware/auth.js";
import { parseSmartClientsJson, parseSmartLaunchContextsJson } from "./smart/config.js";

export type CaseStoreKind = "json" | "file" | "memory" | "sqlite" | "postgres";
export type ProviderMode = "demo" | "gemini" | "sarvam" | "whisper" | "wisprflow";

export interface ApiConfig {
  readonly demoMode: boolean;
  /** Demo-only: when true (requires DEMO_MODE=true), provider/chat routes skip the stored-consent check. Synthetic demo data only. */
  readonly demoAutoConsent?: boolean;
  readonly apiPort: number;
  /** True when SARVAM_API_KEY is set to a non-blank value. The key itself is never stored. */
  readonly sarvamKeyPresent: boolean;
  /** The one browser origin allowed by CORS. */
  readonly webOrigin: string;
  readonly caseStore: CaseStoreKind;
  /** Folder for the JSON case file. Git-ignored. */
  readonly dataDir: string;
  readonly sqlitePath: string;
  readonly providerMode: ProviderMode;
  readonly whisperKeyPresent: boolean;
  readonly wisprflowKeyPresent: boolean;
  /** True when GEMINI_API_KEY is set to a non-blank value. The key itself is never stored. */
  readonly geminiKeyPresent: boolean;
  /** The Gemini model name. Defaults to "gemini-2.5-flash" when GEMINI_MODEL is unset or blank. */
  readonly geminiModel: string;
  /** True when NEBIUS_API_TOKEN is set to a non-blank value. The token itself is never stored. */
  readonly nebiusKeyPresent: boolean;
  /** The Nebius chat model slug. Defaults to the Nebius provider default when SANCHO_NEBIUS_MODEL is unset or blank. */
  readonly nebiusModel: string;
  readonly authJwtSecretPresent: boolean;
  readonly authJwtIssuer: string;
  /**
   * X5 OIDC: true when OIDC_ISSUER_URL or OIDC_JWKS_JSON is set — live mode may
   * then boot without AUTH_JWT_SECRET (asymmetric tokens verify via the JWKS;
   * the shared-secret path stays for tests/dev when a secret is also set).
   */
  readonly oidcEnabled: boolean;
  /** OIDC issuer base URL (expected `iss`, discovery base). Undefined when unset. Carries no credential. */
  readonly oidcIssuerUrl?: string;
  /** Required OIDC audience when set. Undefined when unset (then `aud` is not enforced). */
  readonly oidcAudience?: string;
  /** Dotted claim path for roles in OIDC tokens. Defaults to "roles". */
  readonly oidcRolesClaim: string;
  /** Dotted claim path for the organization id in OIDC tokens. Defaults to "organizationId". */
  readonly oidcOrgClaim: string;
  /** True when OIDC_JWKS_JSON is set (validated here, never stored — public keys only). */
  readonly oidcJwksPresent: boolean;
  /** Browser login client id (public value). Undefined unless OIDC_CLIENT_ID is set. */
  readonly oidcClientId?: string;
  /** True when OIDC_CLIENT_SECRET is set. The secret itself is never stored. */
  readonly oidcClientSecretPresent: boolean;
  /** Effective OIDC callback URL (OIDC_REDIRECT_URI or webOrigin + /v1/auth/callback). */
  readonly oidcRedirectUri?: string;
  /** OIDC login scopes (default "openid profile email"). */
  readonly oidcScopes: string;
  /** Server-side browser session lifetime in seconds (SANCHO_SESSION_TTL_SECONDS, default 3600). */
  readonly sessionTtlSeconds: number;
  /** True only when SANCHO_MFA_REQUIRED is exactly "true". */
  readonly mfaRequired: boolean;
  /** True when SMART_CLIENTS_JSON is set (validated here, secrets never stored). */
  readonly smartClientsJsonPresent: boolean;
  /** True when SMART_LAUNCH_CONTEXT_JSON is set (validated here, never stored). */
  readonly smartLaunchContextsJsonPresent: boolean;
  /** Synthetic/default patient id used for standalone SMART launches. */
  readonly smartStandalonePatientId?: string;
  /** Public SMART issuer base URL when configured (SMART_ISSUER_URL). */
  readonly smartIssuerUrl?: string;
  /** FHIR base URL used as SMART `aud` when configured (SMART_FHIR_BASE_URL). */
  readonly smartFhirBaseUrl?: string;
  /** True when DATABASE_URL (or SANCHO_DATABASE_URL) is set to a non-blank value. The URL itself is never stored. */
  readonly databaseUrlPresent: boolean;
  /** True only when SANCHO_DELETION_STORE is exactly "postgres": the deletion register must use Postgres. */
  readonly deletionStorePostgresRequested: boolean;
  /** True when SANCHO_DELETION_PG_CONNECTION_STRING is set to a non-blank value. The URL itself is never stored. */
  readonly deletionPostgresConnectionStringPresent: boolean;
  /** True only when SANCHO_CMEK_ENABLED is exactly "true". A switch, never a secret. */
  readonly cmekEnabled: boolean;
  /**
   * True when CMEK_KEY_ID is set non-blank (X16). The value itself is read by
   * server.ts (like OIDC_JWKS_JSON) and never stored here; with the local
   * key-file provider it must name the primary key fingerprint, and blank
   * defaults to that fingerprint.
   */
  readonly cmekKeyIdPresent: boolean;
  /**
   * True only when TRUST_PROXY is exactly "true" (W6): the rate limiter then keys by the first
   * `X-Forwarded-For` entry, but only when the socket peer is loopback (the trusted local reverse
   * proxy). Default false: forwarded headers are ignored and the socket peer is the limiter key.
   */
  readonly trustProxy: boolean;
  /**
   * True only when SANCHO_METRICS_ENABLED is exactly "true" (X3): the privacy-safe
   * aggregate metrics endpoint (`GET /v1/metrics`) then answers; unset/blank/false
   * (the default) leaves it 404. A switch, never a secret.
   */
  readonly metricsEnabled: boolean;
  /**
   * True when RECEIPT_PINNED_PUBLIC_KEY_PEM is set to a valid Ed25519 public
   * key (X15): approval receipts must be signed under exactly that pinned
   * key. The public value itself is read by server.ts (like OIDC_JWKS_JSON);
   * only this presence boolean is recorded here. Blank = no explicit pin
   * (server.ts then defaults to the signing key's public half, or refuses
   * embedded-key receipts in live mode).
   */
  readonly receiptPinnedPublicKeyPresent: boolean;
  /** True when ABDM_CLIENT_ID is set to a non-blank value. The ID itself is never stored. */
  readonly abdmClientIdPresent: boolean;
  /** True when ABDM_CLIENT_SECRET is set to a non-blank value. The secret itself is never stored. */
  readonly abdmClientSecretPresent: boolean;
  /** Base URL of the optional dirgha-crew sidecar, e.g. http://127.0.0.1:8100. Undefined when unset. */
  readonly dirghaCrewUrl?: string;
  /** True when DIRGHA_CREW_URL is set to a non-blank value. The URL itself carries no credentials. */
  readonly dirghaCrewUrlPresent: boolean;
  /** CSP rollout mode. Defaults to report-only in demo mode and enforce in live mode. */
  readonly cspMode: CspMode;
  /** Bare IdP origin for the app-shell CSP connect-src placeholder. Undefined when unset. */
  readonly cspIdpOrigin?: string;
}

export class ConfigError extends Error {}

/** Env var selecting the Postgres deletion register (only value accepted when set: "postgres"). */
export const DELETION_STORE_ENV = "SANCHO_DELETION_STORE" as const;

/** Env var carrying the deletion register's Postgres connection string. A credential: validated, never stored or logged. */
export const DELETION_PG_CONNECTION_STRING_ENV = "SANCHO_DELETION_PG_CONNECTION_STRING" as const;

const DEFAULT_API_PORT = 8787;
const CANONICAL_PORT = /^[1-9][0-9]*$/;
const DEFAULT_WEB_ORIGIN = "http://127.0.0.1:5173";
// This file runs from apps/api/src or apps/api/dist, and both sit one level below apps/api.
const DEFAULT_DATA_DIR = fileURLToPath(new URL("../.data/", import.meta.url));
const DEFAULT_SQLITE_PATH = "./data/sancho.db";
const DEFAULT_JWT_ISSUER = "sancho";

/**
 * Reads the API configuration from an environment object.
 *
 * DEMO_MODE is fail-closed: unset or blank means live mode (false). Only the
 * trimmed, lower-cased value "true" enables demo mode deliberately; "false"
 * means live mode. Any other value is a ConfigError naming DEMO_MODE.
 * API_PORT unset gives 8787. Otherwise it must be a canonical decimal integer from 1 to 65535.
 * WEB_ORIGIN unset gives http://127.0.0.1:5173. Otherwise it must be a bare origin with no path.
 * CASE_STORE is `json` (default), `file`, `memory`, `sqlite` or `postgres`. DATA_DIR overrides the JSON folder and
 * SQLITE_PATH overrides the SQLite database. `postgres` requires a valid DATABASE_URL (SANCHO_DATABASE_URL is
 * accepted as a fallback alias) and fails closed without one. SANCHO_DELETION_STORE selects the Postgres
 * deletion register: unset keeps the case-store-derived memory/JSON register, "postgres" requires a valid
 * SANCHO_DELETION_PG_CONNECTION_STRING (fail closed without one), any other value is rejected. The connection
 * string itself is never stored in the returned config. SANCHO_CMEK_ENABLED must be "true" or "false" when
 * set. CMEK_KEY_ID (X16) is presence-only here: server.ts reads the value for the local KMS provider.
 * TRUST_PROXY must be "true" or "false" when set (default false; see the `trustProxy` field).
 * SANCHO_METRICS_ENABLED must be "true" or "false" when set (default false; see `metricsEnabled`).
 * RECEIPT_PINNED_PUBLIC_KEY_PEM, when non-blank, must be a valid Ed25519 public key (X15; presence only recorded).
 * Live mode requires AUTH_JWT_SECRET or an OIDC configuration (X5: OIDC_ISSUER_URL and/or a valid public
 * OIDC_JWKS_JSON, optional OIDC_AUDIENCE, OIDC_ROLES_CLAIM/OIDC_ORG_CLAIM dotted claim paths).
 * DIRGHA_CREW_URL is optional; when set it must be an absolute HTTP(S)
 * endpoint without credentials, query or fragment. SANCHO_CSP_MODE must be enforce or report-only when set
 * (default: report-only in demo, enforce in live). SANCHO_CSP_IDP_ORIGIN, when set, must be a bare https
 * origin (http only on loopback) and is used only as the app-shell CSP connect-src placeholder.
 * ABDM_CLIENT_ID / ABDM_CLIENT_SECRET are owner-issued sandbox credentials (R5): only presence
 * booleans are recorded here, never the values. ABDM_GATEWAY_URL / ABDM_ABHA_URL / ABDM_HPR_URL,
 * when set, must be secure absolute endpoints (https, loopback http allowed, no credentials,
 * query or fragment); the ABDM adapter applies its published sandbox defaults when they are blank.
 */
export function loadConfig(env: Readonly<Record<string, string | undefined>>): ApiConfig {
  const rawDemoMode = (env.DEMO_MODE ?? "").trim().toLowerCase();
  if (rawDemoMode !== "" && rawDemoMode !== "true" && rawDemoMode !== "false") {
    throw new ConfigError("DEMO_MODE must be true or false");
  }
  const demoMode = rawDemoMode === "true";
  const demoAutoConsent = (env.SANCHO_DEMO_AUTO_CONSENT ?? "").trim().toLowerCase() === "true";
  if (demoAutoConsent && !demoMode) {
    throw new ConfigError("SANCHO_DEMO_AUTO_CONSENT requires DEMO_MODE=true");
  }

  const rawPort = env.API_PORT;
  let apiPort = DEFAULT_API_PORT;
  if (rawPort !== undefined) {
    const port = CANONICAL_PORT.test(rawPort) ? Number(rawPort) : Number.NaN;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new ConfigError("API_PORT must be an integer from 1 to 65535");
    }
    apiPort = port;
  }

  const sarvamKeyPresent = (env.SARVAM_API_KEY ?? "").trim().length > 0;

  const webOrigin = env.WEB_ORIGIN ?? DEFAULT_WEB_ORIGIN;
  if (!isBareOrigin(webOrigin)) {
    throw new ConfigError("WEB_ORIGIN must be a bare origin such as http://127.0.0.1:5173");
  }

  const caseStore = env.CASE_STORE ?? "json";
  if (
    caseStore !== "json" &&
    caseStore !== "file" &&
    caseStore !== "memory" &&
    caseStore !== "sqlite" &&
    caseStore !== "postgres"
  ) {
    throw new ConfigError("CASE_STORE must be json, file, memory, sqlite or postgres");
  }

  const databaseUrl =
    [env.DATABASE_URL ?? "", env.SANCHO_DATABASE_URL ?? ""].find((value) => value.trim().length > 0) ?? "";
  const databaseUrlPresent = databaseUrl.trim().length > 0;
  if (caseStore === "postgres") {
    if (!databaseUrlPresent) {
      throw new ConfigError("DATABASE_URL is required when CASE_STORE=postgres");
    }
    if (!isPostgresUrl(databaseUrl.trim())) {
      throw new ConfigError("DATABASE_URL must be a postgres:// or postgresql:// URL");
    }
  }

  const deletionStoreRaw = (env[DELETION_STORE_ENV] ?? "").trim();
  if (deletionStoreRaw !== "" && deletionStoreRaw !== "postgres") {
    throw new ConfigError(`${DELETION_STORE_ENV} must be postgres when set`);
  }
  const deletionStorePostgresRequested = deletionStoreRaw === "postgres";
  const deletionPgConnectionString = (env[DELETION_PG_CONNECTION_STRING_ENV] ?? "").trim();
  const deletionPostgresConnectionStringPresent = deletionPgConnectionString.length > 0;
  if (deletionStorePostgresRequested) {
    if (!deletionPostgresConnectionStringPresent) {
      throw new ConfigError(
        `${DELETION_PG_CONNECTION_STRING_ENV} is required when ${DELETION_STORE_ENV}=postgres`,
      );
    }
    if (!isPostgresUrl(deletionPgConnectionString)) {
      throw new ConfigError(`${DELETION_PG_CONNECTION_STRING_ENV} must be a postgres:// or postgresql:// URL`);
    }
  }

  const dataDir = env.DATA_DIR ?? DEFAULT_DATA_DIR;
  const sqlitePath = env.SQLITE_PATH ?? DEFAULT_SQLITE_PATH;
  if (sqlitePath.trim().length === 0) throw new ConfigError("SQLITE_PATH must not be blank");

  const providerMode = env.PROVIDER_MODE ?? (demoMode ? "demo" : "sarvam");
  if (
    providerMode !== "demo" &&
    providerMode !== "gemini" &&
    providerMode !== "sarvam" &&
    providerMode !== "whisper" &&
    providerMode !== "wisprflow"
  ) {
    throw new ConfigError("PROVIDER_MODE must be demo, gemini, sarvam, whisper or wisprflow");
  }

  const geminiModel = (env.GEMINI_MODEL ?? "").trim() || "gemini-2.5-flash";

  const nebiusModel = (env.SANCHO_NEBIUS_MODEL ?? "").trim() || "meta-llama/Meta-Llama-3.1-70B-Instruct";

  const whisperApiUrl = env.WHISPER_API_URL ?? "";
  if (whisperApiUrl.trim().length > 0 && !isHttpEndpoint(whisperApiUrl)) {
    throw new ConfigError("WHISPER_API_URL must be an absolute HTTP(S) endpoint without credentials, query or fragment");
  }

  const wisprflowApiUrl = env.WISPRFLOW_API_URL ?? "";
  if (wisprflowApiUrl.trim().length > 0 && !isHttpEndpoint(wisprflowApiUrl)) {
    throw new ConfigError("WISPRFLOW_API_URL must be an absolute HTTP(S) endpoint without credentials, query or fragment");
  }

  const authJwtSecret = env.AUTH_JWT_SECRET ?? "";
  const authJwtSecretPresent = authJwtSecret.trim().length > 0;
  const authJwtIssuer = env.AUTH_JWT_ISSUER ?? DEFAULT_JWT_ISSUER;
  if (authJwtIssuer.trim().length === 0) throw new ConfigError("AUTH_JWT_ISSUER must not be blank");

  // X5 OIDC: issuer-url discovery and/or an inline public JWKS. A non-blank
  // OIDC_JWKS_JSON must parse as a valid public-key JWKS here (fail closed at
  // startup); its value is never stored in the returned config.
  const oidcIssuerUrlRaw = (env.OIDC_ISSUER_URL ?? "").trim();
  if (oidcIssuerUrlRaw.length > 0 && !isSecureEndpoint(oidcIssuerUrlRaw)) {
    throw new ConfigError(
      "OIDC_ISSUER_URL must be an absolute https endpoint without credentials, query or fragment (loopback http allowed)",
    );
  }
  const oidcJwksJson = env.OIDC_JWKS_JSON ?? "";
  const oidcJwksPresent = oidcJwksJson.trim().length > 0;
  if (oidcJwksPresent) {
    try {
      parseJwks(oidcJwksJson);
    } catch (error) {
      if (error instanceof OidcConfigError) throw new ConfigError(error.message);
      throw new ConfigError("OIDC_JWKS_JSON must be a valid JWKS document with public keys");
    }
  }
  const oidcEnabled = oidcIssuerUrlRaw.length > 0 || oidcJwksPresent;
  if (!demoMode && !authJwtSecretPresent && !oidcEnabled) {
    throw new ConfigError(
      "AUTH_JWT_SECRET is required when DEMO_MODE=false (or configure OIDC_ISSUER_URL / OIDC_JWKS_JSON)",
    );
  }
  const oidcAudienceRaw = (env.OIDC_AUDIENCE ?? "").trim();
  const oidcRolesClaim = (env.OIDC_ROLES_CLAIM ?? "").trim() || "roles";
  if (!isClaimPath(oidcRolesClaim)) throw new ConfigError("OIDC_ROLES_CLAIM must be a dotted claim path");
  const oidcOrgClaim = (env.OIDC_ORG_CLAIM ?? "").trim() || "organizationId";
  if (!isClaimPath(oidcOrgClaim)) throw new ConfigError("OIDC_ORG_CLAIM must be a dotted claim path");

  // Browser OIDC login (Authorization Code + PKCE). Partial login config fails
  // closed at startup; the client secret is never stored in the returned config.
  const oidcClientIdRaw = (env.OIDC_CLIENT_ID ?? "").trim();
  const oidcClientSecretPresent = (env.OIDC_CLIENT_SECRET ?? "").trim().length > 0;
  const oidcRedirectRaw = (env.OIDC_REDIRECT_URI ?? "").trim();
  if (
    oidcClientIdRaw.length > 0 ||
    oidcClientSecretPresent ||
    oidcRedirectRaw.length > 0
  ) {
    if (oidcClientIdRaw.length === 0) throw new ConfigError("OIDC_CLIENT_ID is required when OIDC login is configured");
    if (oidcIssuerUrlRaw.length === 0) {
      throw new ConfigError("OIDC_ISSUER_URL is required when OIDC_CLIENT_ID is set");
    }
  }
  const oidcRedirectUri =
    oidcClientIdRaw.length > 0
      ? oidcRedirectRaw.length > 0
        ? oidcRedirectRaw
        : `${webOrigin}/v1/auth/callback`
      : undefined;
  if (oidcRedirectUri !== undefined && !isSecureEndpoint(oidcRedirectUri)) {
    throw new ConfigError(
      "OIDC_REDIRECT_URI must be an absolute https endpoint without credentials, query or fragment (loopback http allowed)",
    );
  }
  const oidcScopes = (env.OIDC_SCOPES ?? "").trim() || "openid profile email";

  const rawSessionTtl = (env.SANCHO_SESSION_TTL_SECONDS ?? "").trim();
  let sessionTtlSeconds = 3600;
  if (rawSessionTtl.length > 0) {
    if (!/^[1-9][0-9]*$/u.test(rawSessionTtl)) {
      throw new ConfigError("SANCHO_SESSION_TTL_SECONDS must be an integer from 60 to 604800");
    }
    const value = Number(rawSessionTtl);
    if (!Number.isInteger(value) || value < 60 || value > 604800) {
      throw new ConfigError("SANCHO_SESSION_TTL_SECONDS must be an integer from 60 to 604800");
    }
    sessionTtlSeconds = value;
  }

  const rawMfaRequired = (env.SANCHO_MFA_REQUIRED ?? "").trim().toLowerCase();
  if (rawMfaRequired !== "" && rawMfaRequired !== "true" && rawMfaRequired !== "false") {
    throw new ConfigError("SANCHO_MFA_REQUIRED must be true or false");
  }
  const mfaRequired = rawMfaRequired === "true";

  const smartClientsRaw = env.SMART_CLIENTS_JSON ?? "";
  const smartClientsJsonPresent = smartClientsRaw.trim().length > 0;
  if (smartClientsJsonPresent) {
    try {
      parseSmartClientsJson(smartClientsRaw);
    } catch (error) {
      throw new ConfigError(error instanceof Error ? error.message : "SMART_CLIENTS_JSON is invalid");
    }
  }
  const smartLaunchRaw = env.SMART_LAUNCH_CONTEXT_JSON ?? "";
  const smartLaunchContextsJsonPresent = smartLaunchRaw.trim().length > 0;
  if (smartLaunchContextsJsonPresent) {
    try {
      parseSmartLaunchContextsJson(smartLaunchRaw);
    } catch (error) {
      throw new ConfigError(error instanceof Error ? error.message : "SMART_LAUNCH_CONTEXT_JSON is invalid");
    }
  }
  const smartStandalonePatientId = (env.SMART_STANDALONE_PATIENT_ID ?? "").trim() || undefined;
  const smartIssuerRaw = (env.SMART_ISSUER_URL ?? "").trim();
  if (smartIssuerRaw.length > 0 && !isSecureEndpoint(smartIssuerRaw)) {
    throw new ConfigError(
      "SMART_ISSUER_URL must be an absolute https endpoint without credentials, query or fragment (loopback http allowed)",
    );
  }
  const smartFhirRaw = (env.SMART_FHIR_BASE_URL ?? "").trim();
  if (smartFhirRaw.length > 0 && !isSecureEndpoint(smartFhirRaw)) {
    throw new ConfigError(
      "SMART_FHIR_BASE_URL must be an absolute https endpoint without credentials, query or fragment (loopback http allowed)",
    );
  }

  const dirghaCrewUrl = (env.DIRGHA_CREW_URL ?? "").trim();
  if (dirghaCrewUrl.length > 0 && !isHttpEndpoint(dirghaCrewUrl)) {
    throw new ConfigError("DIRGHA_CREW_URL must be an absolute HTTP(S) endpoint without credentials, query or fragment");
  }

  const rawCmekEnabled = (env.SANCHO_CMEK_ENABLED ?? "").trim().toLowerCase();
  if (rawCmekEnabled !== "" && rawCmekEnabled !== "true" && rawCmekEnabled !== "false") {
    throw new ConfigError("SANCHO_CMEK_ENABLED must be true or false");
  }
  const cmekEnabled = rawCmekEnabled === "true";
  const cmekKeyIdPresent = (env.CMEK_KEY_ID ?? "").trim().length > 0;

  for (const abdmUrlEnv of ["ABDM_GATEWAY_URL", "ABDM_ABHA_URL", "ABDM_HPR_URL"] as const) {
    const abdmUrl = (env[abdmUrlEnv] ?? "").trim();
    if (abdmUrl.length > 0 && !isSecureEndpoint(abdmUrl)) {
      throw new ConfigError(
        `${abdmUrlEnv} must be an absolute https endpoint without credentials, query or fragment (loopback http allowed)`,
      );
    }
  }

  const rawTrustProxy = (env.TRUST_PROXY ?? "").trim().toLowerCase();
  if (rawTrustProxy !== "" && rawTrustProxy !== "true" && rawTrustProxy !== "false") {
    throw new ConfigError("TRUST_PROXY must be true or false");
  }
  const trustProxy = rawTrustProxy === "true";

  const rawMetricsEnabled = (env.SANCHO_METRICS_ENABLED ?? "").trim().toLowerCase();
  if (rawMetricsEnabled !== "" && rawMetricsEnabled !== "true" && rawMetricsEnabled !== "false") {
    throw new ConfigError("SANCHO_METRICS_ENABLED must be true or false");
  }
  const metricsEnabled = rawMetricsEnabled === "true";

  // X15 receipt trust pinning: a non-blank pin must be a valid Ed25519 public
  // key (fail closed at startup); its value is never stored in the config.
  const receiptPinnedRaw = (env.RECEIPT_PINNED_PUBLIC_KEY_PEM ?? "").trim();
  if (receiptPinnedRaw.length > 0) {
    try {
      canonicalPublicKeyPem(receiptPinnedRaw);
    } catch {
      throw new ConfigError("RECEIPT_PINNED_PUBLIC_KEY_PEM must be a valid Ed25519 public key");
    }
  }
  const receiptPinnedPublicKeyPresent = receiptPinnedRaw.length > 0;

  const rawCspMode = (env.SANCHO_CSP_MODE ?? "").trim().toLowerCase();
  if (rawCspMode !== "" && rawCspMode !== "enforce" && rawCspMode !== "report-only") {
    throw new ConfigError("SANCHO_CSP_MODE must be enforce or report-only");
  }
  const cspMode: CspMode = rawCspMode === "" ? (demoMode ? "report-only" : "enforce") : rawCspMode;

  const rawCspIdpOrigin = (env.SANCHO_CSP_IDP_ORIGIN ?? "").trim();
  let cspIdpOrigin: string | undefined;
  if (rawCspIdpOrigin.length > 0) {
    if (!isSecureBareOrigin(rawCspIdpOrigin)) {
      throw new ConfigError("SANCHO_CSP_IDP_ORIGIN must be a bare https origin (loopback http allowed)");
    }
    cspIdpOrigin = rawCspIdpOrigin;
  }

  return {
    demoMode,
    demoAutoConsent: demoAutoConsent ? true : undefined,    apiPort,
    sarvamKeyPresent,
    webOrigin,
    caseStore,
    dataDir,
    sqlitePath,
    providerMode,
    whisperKeyPresent: (env.WHISPER_API_KEY ?? "").trim().length > 0,
    wisprflowKeyPresent: (env.WISPRFLOW_API_KEY ?? "").trim().length > 0,
    geminiKeyPresent: (env.GEMINI_API_KEY ?? "").trim().length > 0,
    geminiModel,
    nebiusKeyPresent: (env.NEBIUS_API_TOKEN ?? "").trim().length > 0,
    nebiusModel,
    authJwtSecretPresent,
    authJwtIssuer,
    oidcEnabled,
    oidcIssuerUrl: oidcIssuerUrlRaw.length > 0 ? oidcIssuerUrlRaw.replace(/\/+$/, "") : undefined,
    oidcAudience: oidcAudienceRaw.length > 0 ? oidcAudienceRaw : undefined,
    oidcRolesClaim,
    oidcOrgClaim,
    oidcJwksPresent,
    oidcClientId: oidcClientIdRaw.length > 0 ? oidcClientIdRaw : undefined,
    oidcClientSecretPresent,
    oidcRedirectUri,
    oidcScopes,
    sessionTtlSeconds,
    mfaRequired,
    smartClientsJsonPresent,
    smartLaunchContextsJsonPresent,
    smartStandalonePatientId,
    smartIssuerUrl: smartIssuerRaw.length > 0 ? smartIssuerRaw.replace(/\/+$/u, "") : undefined,
    smartFhirBaseUrl: smartFhirRaw.length > 0 ? smartFhirRaw.replace(/\/+$/u, "") : undefined,
    databaseUrlPresent,
    deletionStorePostgresRequested,
    deletionPostgresConnectionStringPresent,
    cmekEnabled,
    cmekKeyIdPresent,
    trustProxy,
    metricsEnabled,
    receiptPinnedPublicKeyPresent,
    abdmClientIdPresent: (env.ABDM_CLIENT_ID ?? "").trim().length > 0,
    abdmClientSecretPresent: (env.ABDM_CLIENT_SECRET ?? "").trim().length > 0,
    dirghaCrewUrl: dirghaCrewUrl.length > 0 ? dirghaCrewUrl : undefined,
    dirghaCrewUrlPresent: dirghaCrewUrl.length > 0,
    cspMode,
    cspIdpOrigin,
  };
}

function isClaimPath(value: string): boolean {
  return /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(value);
}

function isSecureBareOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1" || url.hostname === "[::1]";
    return (
      url.origin === value &&
      url.username.length === 0 &&
      url.password.length === 0 &&
      (url.protocol === "https:" || (url.protocol === "http:" && loopback))
    );
  } catch {
    return false;
  }
}

function isBareOrigin(value: string): boolean {
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}

/**
 * Absolute endpoint that may carry credentials: https anywhere, http only on
 * loopback. No credentials, query or fragment (via `isHttpEndpoint`).
 */
export function isSecureEndpoint(value: string): boolean {
  if (!isHttpEndpoint(value)) return false;
  try {
    const url = new URL(value);
    const loopback =
      url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1" || url.hostname === "[::1]";
    return url.protocol === "https:" || (url.protocol === "http:" && loopback);
  } catch {
    return false;
  }
}

/** Absolute HTTP(S) endpoint with no credentials, query or fragment. */
export function isHttpEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username.length === 0 &&
      url.password.length === 0 &&
      url.search.length === 0 &&
      url.hash.length === 0
    );
  } catch {
    return false;
  }
}

function isPostgresUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "postgres:" || url.protocol === "postgresql:") && url.hostname.length > 0 && url.pathname.length > 1;
  } catch {
    return false;
  }
}

/**
 * Loads a .env file when it exists. process.loadEnvFile does not override variables that are already set.
 */
export function loadDotEnv(file: URL): void {
  const path = fileURLToPath(file);
  if (existsSync(path)) {
    process.loadEnvFile(path);
  }
}
