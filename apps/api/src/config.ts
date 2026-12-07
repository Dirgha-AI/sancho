import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type CaseStoreKind = "json" | "file" | "memory" | "sqlite";
export type ProviderMode = "demo" | "sarvam" | "whisper";

export interface ApiConfig {
  readonly demoMode: boolean;
  /** True only when CLINIC_ENABLED trimmed/lowercased is exactly "true". Clinic configs are never demo. */
  readonly clinicEnabled: boolean;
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
  readonly authJwtSecretPresent: boolean;
  readonly authJwtIssuer: string;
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
 * Fail-closed DEMO_MODE (F2): demo mode is on only when the trimmed,
 * lower-cased value is exactly "true". Unset, blank, "false", "0", or any
 * other value means live mode, which requires AUTH_JWT_SECRET below.
 * A clinic-enabled config (CLINIC_ENABLED exactly "true") forces live mode:
 * DEMO_MODE=true with clinic enabled is a ConfigError, never silent demo.
 * When demo mode is active a loud warning is printed here so the mode is
 * visible at startup (the server additionally prints the mode on listen).
 * API_PORT unset gives 8787. Otherwise it must be a canonical decimal integer from 1 to 65535.
 * WEB_ORIGIN unset gives http://127.0.0.1:5173. Otherwise it must be a bare origin with no path.
 * CASE_STORE is `json` (default), `file`, `memory` or `sqlite`. DATA_DIR overrides the JSON folder and
 * SQLITE_PATH overrides the SQLite database. Live mode requires AUTH_JWT_SECRET.
 */
export function loadConfig(env: Readonly<Record<string, string | undefined>>): ApiConfig {
  const demoMode = (env.DEMO_MODE ?? "").trim().toLowerCase() === "true";
  const clinicEnabled = (env.CLINIC_ENABLED ?? "").trim().toLowerCase() === "true";
  if (clinicEnabled && demoMode) {
    throw new ConfigError("DEMO_MODE=true is not allowed when CLINIC_ENABLED=true (clinic configs must run in live mode)");
  }
  if (demoMode) {
    console.warn(
      "WARNING: Sancho DEMO_MODE is active — synthetic fixtures only, no live provider or tenant auth. Do NOT use demo mode with real patient data.",
    );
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
  if (caseStore !== "json" && caseStore !== "file" && caseStore !== "memory" && caseStore !== "sqlite") {
    throw new ConfigError("CASE_STORE must be json, file, memory or sqlite");
  }

  const dataDir = env.DATA_DIR ?? DEFAULT_DATA_DIR;
  const sqlitePath = env.SQLITE_PATH ?? DEFAULT_SQLITE_PATH;
  if (sqlitePath.trim().length === 0) throw new ConfigError("SQLITE_PATH must not be blank");

  const providerMode = env.PROVIDER_MODE ?? (demoMode ? "demo" : "sarvam");
  if (providerMode !== "demo" && providerMode !== "sarvam" && providerMode !== "whisper") {
    throw new ConfigError("PROVIDER_MODE must be demo, sarvam or whisper");
  }

  const whisperApiUrl = env.WHISPER_API_URL ?? "";
  if (whisperApiUrl.trim().length > 0 && !isHttpEndpoint(whisperApiUrl)) {
    throw new ConfigError("WHISPER_API_URL must be an absolute HTTP(S) endpoint without credentials, query or fragment");
  }

  const authJwtSecret = env.AUTH_JWT_SECRET ?? "";
  const authJwtSecretPresent = authJwtSecret.trim().length > 0;
  if (!demoMode && !authJwtSecretPresent) {
    throw new ConfigError("AUTH_JWT_SECRET is required in live mode (DEMO_MODE is not exactly true)");
  }
  const authJwtIssuer = env.AUTH_JWT_ISSUER ?? DEFAULT_JWT_ISSUER;
  if (authJwtIssuer.trim().length === 0) throw new ConfigError("AUTH_JWT_ISSUER must not be blank");

  return {
    demoMode,
    clinicEnabled,
    apiPort,
    sarvamKeyPresent,
    webOrigin,
    caseStore,
    dataDir,
    sqlitePath,
    providerMode,
    whisperKeyPresent: (env.WHISPER_API_KEY ?? "").trim().length > 0,
    authJwtSecretPresent,
    authJwtIssuer,
  };
}

function isBareOrigin(value: string): boolean {
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}

function isHttpEndpoint(value: string): boolean {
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

/**
 * Loads a .env file when it exists. process.loadEnvFile does not override variables that are already set.
 */
export function loadDotEnv(file: URL): void {
  const path = fileURLToPath(file);
  if (existsSync(path)) {
    process.loadEnvFile(path);
  }
}
