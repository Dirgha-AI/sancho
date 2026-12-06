import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type CaseStoreKind = "json" | "file" | "memory" | "sqlite" | "postgres";
export type ProviderMode = "demo" | "gemini" | "sarvam" | "whisper" | "wisprflow";

export interface ApiConfig {
  readonly demoMode: boolean;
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
  readonly authJwtSecretPresent: boolean;
  readonly authJwtIssuer: string;
  /** True when DATABASE_URL (or SANCHO_DATABASE_URL) is set to a non-blank value. The URL itself is never stored. */
  readonly databaseUrlPresent: boolean;
  /** True only when SANCHO_CMEK_ENABLED is exactly "true". A switch, never a secret. */
  readonly cmekEnabled: boolean;
  /** Base URL of the optional dirgha-crew sidecar, e.g. http://127.0.0.1:8100. Undefined when unset. */
  readonly dirghaCrewUrl?: string;
  /** True when DIRGHA_CREW_URL is set to a non-blank value. The URL itself carries no credentials. */
  readonly dirghaCrewUrlPresent: boolean;
}

export class ConfigError extends Error {}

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
 * DEMO_MODE is false only when its trimmed, lower-cased value is "false".
 * Any other value, including unset, means demo mode.
 * API_PORT unset gives 8787. Otherwise it must be a canonical decimal integer from 1 to 65535.
 * WEB_ORIGIN unset gives http://127.0.0.1:5173. Otherwise it must be a bare origin with no path.
 * CASE_STORE is `json` (default), `file`, `memory`, `sqlite` or `postgres`. DATA_DIR overrides the JSON folder and
 * SQLITE_PATH overrides the SQLite database. `postgres` requires a valid DATABASE_URL (SANCHO_DATABASE_URL is
 * accepted as a fallback alias) and fails closed without one. SANCHO_CMEK_ENABLED must be "true" or "false" when
 * set. Live mode requires AUTH_JWT_SECRET. DIRGHA_CREW_URL is optional; when set it must be an absolute HTTP(S)
 * endpoint without credentials, query or fragment.
 */
export function loadConfig(env: Readonly<Record<string, string | undefined>>): ApiConfig {
  const demoMode = (env.DEMO_MODE ?? "true").trim().toLowerCase() !== "false";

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
  if (!demoMode && !authJwtSecretPresent) {
    throw new ConfigError("AUTH_JWT_SECRET is required when DEMO_MODE=false");
  }
  const authJwtIssuer = env.AUTH_JWT_ISSUER ?? DEFAULT_JWT_ISSUER;
  if (authJwtIssuer.trim().length === 0) throw new ConfigError("AUTH_JWT_ISSUER must not be blank");

  const dirghaCrewUrl = (env.DIRGHA_CREW_URL ?? "").trim();
  if (dirghaCrewUrl.length > 0 && !isHttpEndpoint(dirghaCrewUrl)) {
    throw new ConfigError("DIRGHA_CREW_URL must be an absolute HTTP(S) endpoint without credentials, query or fragment");
  }

  const rawCmekEnabled = (env.SANCHO_CMEK_ENABLED ?? "").trim().toLowerCase();
  if (rawCmekEnabled !== "" && rawCmekEnabled !== "true" && rawCmekEnabled !== "false") {
    throw new ConfigError("SANCHO_CMEK_ENABLED must be true or false");
  }
  const cmekEnabled = rawCmekEnabled === "true";

  return {
    demoMode,
    apiPort,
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
    authJwtSecretPresent,
    authJwtIssuer,
    databaseUrlPresent,
    cmekEnabled,
    dirghaCrewUrl: dirghaCrewUrl.length > 0 ? dirghaCrewUrl : undefined,
    dirghaCrewUrlPresent: dirghaCrewUrl.length > 0,
  };
}

function isBareOrigin(value: string): boolean {
  try {
    return new URL(value).origin === value;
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
