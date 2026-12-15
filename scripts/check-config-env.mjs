import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Asserts every env var named in the compose files and the committed env
 * examples is actually read by the code, and that the sovereign example
 * matches the sovereign subset exactly.
 *
 * Adapted port for this (public) base — see the differences from the
 * private checker this was ported from:
 * - Source of truth here: `env.<NAME>` reads in apps/api/src/config.ts,
 *   plus the `process.env.<NAME>` reads in apps/api/src/server.ts and
 *   apps/api/src/app.ts (integrated env seams live there), plus
 *   bracket reads `env[CONST]` resolved through `export const CONST =
 *   "NAME"` declarations in config.ts/server.ts (deletion-store vars).
 *   The constant-read modules the private checker also scans (dev-KMS
 *   provider, lokahi client/clinician keys, twin gate) are included
 *   only when the file exists on this base (existence-guarded below);
 *   the deletion worker scheduler module joined that list at step 12
 *   (its interval env var is read via an exported constant). The Python
 *   crew sidecar (services/dirgha-crew) also counts: its os.environ reads
 *   are readers for sidecar-only vars such as the TLS cert/key files.
 * - `SOVEREIGN_SUBSET` is the exact env surface the sovereign compose
 *   file may pass. Names without a landed parser on this base (lokahi/
 *   meter/swarm vars, the crew-service seam) are
 *   absent by design, not drift — they land with their owning epics and
 *   join the subset in the same PR. (The OIDC/JWKS block joined at X5;
 *   the local-KMS block SANCHO_KMS_KEY_FILE / SANCHO_KMS_RETIRED_KEY_FILES
 *   / CMEK_KEY_ID joined at X16, while the legacy SANCHO_DEV_KMS_*
 *   spellings stay drill-only fallbacks outside the sovereign surface.)
 *   `PROVIDER_MODE` joined the subset with the T7.7 inference-mock seam
 *   (config.ts reads it): its sovereign default is the live-mode
 *   `sarvam` fallback, and `WHISPER_API_URL` must never default to the
 *   mock service — wiring the mock is an explicit operator opt-in
 *   (profile + PROVIDER_MODE=whisper + URL), asserted below.
 * - `PUBLIC_EXAMPLE_DRIFT` allowlists pre-existing .env.example keys
 *   that no code reads on this base. They are allowed ONLY in
 *   .env.example (never copied into the sovereign example/compose);
 *   retiring or aliasing them is an open decision for their port PRs.
 * - Sovereign fail-closed assertions cover all four `${VAR:?}` vars
 *   (POSTGRES_PASSWORD, POSTGRES_APP_PASSWORD, AUTH_JWT_SECRET,
 *   WEB_ORIGIN), not just the two the private checker asserted.
 *
 * Two documented exceptions live outside the API: NODE_ENV
 * (Node/Vite convention) and POSTGRES_* (read by the postgres image /
 * init scripts in the sovereign compose file, not by the API
 * directly; see docker-compose.sovereign.yml).
 * VITE_* keys are validated against apps/web/src instead.
 *
 * All paths are derived from this file's location (repo root) — no
 * workstation paths, no environment-specific directories.
 */
export const POSTGRES_ENV = new Set(["POSTGRES_DB", "POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_APP_PASSWORD"]);

/** Exact env surface the sovereign compose/example may carry on this base. */
export const SOVEREIGN_SUBSET = new Set([
  "API_PORT",
  "AUTH_JWT_ISSUER",
  "AUTH_JWT_SECRET",
  "CASE_STORE",
  "CLINICIAN_TRUSTED_KEYS",
  "DATABASE_URL",
  "DATA_DIR",
  "DEMO_MODE",
  "GEMINI_API_KEY",
  "GEMINI_MODEL",
  "HOST",
  "NODE_ENV",
  "OPENROUTER_API_KEY",
  "NEBIUS_API_TOKEN",
  // X5 OIDC/JWKS block (config.ts validates it; server.ts reads the JWKS):
  // blank = shared-secret HS256 auth only.
  "OIDC_AUDIENCE",
  "OIDC_ISSUER_URL",
  "OIDC_JWKS_JSON",
  "OIDC_ORG_CLAIM",
  "OIDC_ROLES_CLAIM",
  "SANCHO_NEBIUS_MODEL",
  "PROVIDER_MODE",
  "RECEIPT_SIGNING_PRIVATE_KEY_PEM",
  // X15 receipt trust pinning (config.ts validates the public pin; server.ts
  // reads its value): blank = signing-key public half, else live-refused.
  "RECEIPT_PINNED_PUBLIC_KEY_PEM",
  "SANCHO_CMEK_ENABLED",
  // X16 local key-file KMS (local-kms-provider.ts reads the file vars via
  // exported constants; server.ts reads CMEK_KEY_ID): blank files = CMEK
  // refused at boot when enabled, blank CMEK_KEY_ID = primary fingerprint.
  "SANCHO_KMS_KEY_FILE",
  "SANCHO_KMS_RETIRED_KEY_FILES",
  "CMEK_KEY_ID",
  "SANCHO_DATABASE_URL",
  "SARVAM_API_KEY",
  "SMALLEST_API_KEY",
  "SQLITE_PATH",
  "WEB_ORIGIN",
  "WHISPER_API_KEY",
  "WHISPER_API_URL",
  // Integrated-stack vars a sovereign deployment may surface blank (step 12):
  // headers CSP rollout, deletion register + worker tick, audit/trace/bundle
  // env seams. Allowed in the subset/example; the compose file sets none of
  // them by default.
  "SANCHO_CSP_MODE",
  "SANCHO_CSP_IDP_ORIGIN",
  "SANCHO_DELETION_STORE",
  "SANCHO_DELETION_PG_CONNECTION_STRING",
  "SANCHO_DELETION_WORKER_INTERVAL_MS",
  "SANCHO_AUDIT_LEDGER_PATH",
  "SANCHO_TRACE_LOG_DIR",
  "SANCHO_BUNDLE_SIGNING_KEY_PATH",
]);

/**
 * Pre-existing .env.example keys with no reader on this base.
 * Allowed in .env.example only; never part of the sovereign subset.
 */
export const PUBLIC_EXAMPLE_DRIFT = new Set([
  "SANCHO_AUTH_MODE",
  "SANCHO_DB_NAME",
  "SANCHO_DB_PASSWORD",
  "SANCHO_DB_USER",
  "SANCHO_JWT_SECRET",
  "SANCHO_SPEECH_ENDPOINT",
  "SANCHO_SPEECH_PROVIDER",
  "SANCHO_TELEMETRY_NO_PHI",
  "SANCHO_ZERO_RETENTION_MANDATE",
]);

const KNOWN_DEFAULT_SECRET = /sovereign_secure_change_me|replace_with_a_long_random|replace_with_strong_password/i;

export function envKeysFrom(text, pattern) {
  return new Set([...text.matchAll(pattern)].map((match) => match[1]));
}

export function parseEnvFileKeys(text) {
  const keys = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    keys.add(line.slice(0, eq).trim());
  }
  return keys;
}

function stripCommentLines(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
}

/** Returns Map<service, Map<envKey, envValue>> from a compose file's `environment:` blocks. */
export function parseComposeEnvs(text) {
  const lines = stripCommentLines(text).split(/\r?\n/);
  const services = new Map();
  let current = null;
  let inEnvironment = false;
  for (const line of lines) {
    const service = line.match(/^  ([a-z0-9][a-z0-9-]*):\s*$/);
    if (service) {
      current = service[1];
      if (!services.has(current)) services.set(current, new Map());
      inEnvironment = false;
      continue;
    }
    if (current === null) continue;
    if (/^    environment:\s*$/.test(line)) {
      inEnvironment = true;
      continue;
    }
    if (/^    \S/.test(line)) inEnvironment = false;
    if (!inEnvironment) continue;
    const mapping = line.match(/^\s+([A-Z][A-Z0-9_]*):\s*(.*)$/);
    const listItem = line.match(/^\s+-\s+([A-Z][A-Z0-9_]*)=(.*)$/);
    const found = mapping ?? listItem;
    if (found) services.get(current).set(found[1], found[2].trim());
  }
  return services;
}

const VITE_BUILTINS = new Set(["DEV", "PROD", "MODE", "SSR", "BASE_URL"]);

function webEnvKeys(repoRoot) {
  const keys = new Set();
  const collect = (text) => {
    for (const key of envKeysFrom(text, /import\.meta\.env\.([A-Z][A-Z0-9_]*)/g)) {
      if (!VITE_BUILTINS.has(key)) keys.add(key);
    }
  };
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".test.tsx")) {
        collect(readFileSync(path, "utf8"));
      }
    }
  };
  walk(join(repoRoot, "apps/web/src"));
  collect(readFileSync(join(repoRoot, "apps/web/src/vite-env.d.ts"), "utf8"));
  return keys;
}

/**
 * Modules that read env vars by exported constant (quoted "SANCHO_*"
 * names) rather than via config.ts/server.ts, on the private base.
 * Existence-guarded: a module contributes its constants only after it
 * has landed on this base, so the checker tracks the surface as it
 * grows instead of failing on files that are not here yet. The ABDM
 * adapter (R5) joined that list the same way: it reads its ABDM_*
 * credentials/base URLs through exported env-name constants, so its
 * quoted ABDM_* names count as reads.
 */
const OPTIONAL_CONSTANT_MODULES = [
  // Local KMS provider key-file env vars (X16, apps/api/src/crypto/);
  // dev-kms-provider.ts is its compatibility re-export for the ops drills.
  "apps/api/src/crypto/local-kms-provider.ts",
  "apps/api/src/crypto/dev-kms-provider.ts",
  // Lokahi gate client env vars (route wiring consumes them as helpers).
  "apps/api/src/lokahi/client.ts",
  // OCR twin-gate threshold env var (OCR route wiring consumes it).
  "apps/api/src/twin-gate.ts",
  // Lokahi clinician-key registry env var (approve wiring consumes it).
  "apps/api/src/lokahi/clinician-keys.ts",
  // Deletion worker interval (read via exported constant; integrated step 9).
  "apps/api/src/store/deletion-worker-scheduler.ts",
  // ABDM sandbox adapter env names (exported ABDM_*_ENV constants; R5).
  "apps/api/src/abdm/abdm-adapter.ts",
];

export function collectApiEnv(repoRoot) {
  const configText = readFileSync(join(repoRoot, "apps/api/src/config.ts"), "utf8");
  const serverText = readFileSync(join(repoRoot, "apps/api/src/server.ts"), "utf8");
  const appText = readFileSync(join(repoRoot, "apps/api/src/app.ts"), "utf8");
  const fromConfig = envKeysFrom(configText, /\benv\.([A-Z][A-Z0-9_]*)/g);
  // Keys read through the readBoolean(env, "NAME") helper are not `env.NAME` reads.
  for (const key of envKeysFrom(configText, /\breadBoolean\(env,\s*"([A-Z][A-Z0-9_]*)"/g)) fromConfig.add(key);
  // Bracket reads `env[CONST]` resolved through exported const declarations
  // in config.ts/server.ts (e.g. DELETION_STORE_ENV = "SANCHO_DELETION_STORE").
  const constNames = new Map();
  for (const text of [configText, serverText]) {
    for (const match of text.matchAll(/export const ([A-Z_][A-Z0-9_]*) = "([A-Z][A-Z0-9_]*)"/g)) {
      constNames.set(match[1], match[2]);
    }
  }
  for (const text of [configText, serverText]) {
    for (const match of text.matchAll(/\benv\[([A-Z_][A-Z0-9_]*)\]/g)) {
      const resolved = constNames.get(match[1]);
      if (resolved !== undefined) fromConfig.add(resolved);
    }
  }
  const fromServer = new Set([
    ...envKeysFrom(serverText, /process\.env\.([A-Z][A-Z0-9_]*)/g),
    ...envKeysFrom(appText, /process\.env\.([A-Z][A-Z0-9_]*)/g),
  ]);
  // Python sidecar env reads (services/dirgha-crew): the sidecar owns its
  // DIRGHA_CREW_* surface (auth token also read in server.ts; TLS cert/key
  // files are sidecar-only), so its os.environ reads count as readers too.
  const fromCrewPython = new Set();
  const crewDir = join(repoRoot, "services/dirgha-crew/dirgha_crew");
  if (existsSync(crewDir)) {
    const walkPy = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walkPy(path);
        else if (entry.name.endsWith(".py")) {
          const text = readFileSync(path, "utf8");
          for (const key of envKeysFrom(text, /os\.environ\.get\(\s*"([A-Z][A-Z0-9_]*)"/g)) fromCrewPython.add(key);
          for (const key of envKeysFrom(text, /os\.environ\[\s*"([A-Z][A-Z0-9_]*)"\s*\]/g)) fromCrewPython.add(key);
        }
      }
    };
    walkPy(crewDir);
  }
  const fromOptionalModules = new Set();
  for (const relativePath of OPTIONAL_CONSTANT_MODULES) {
    const path = join(repoRoot, relativePath);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    for (const key of envKeysFrom(text, /"((?:SANCHO_)[A-Z0-9_]+)"/g)) fromOptionalModules.add(key);
    // The ABDM adapter's env surface is ABDM_*, not SANCHO_* (R5).
    if (relativePath.endsWith("abdm-adapter.ts")) {
      for (const key of envKeysFrom(text, /"(ABDM_[A-Z0-9_]+)"/g)) fromOptionalModules.add(key);
    }
  }
  return {
    fromConfig,
    fromServer,
    fromCrewPython,
    apiEnv: new Set([...fromConfig, ...fromServer, ...fromOptionalModules, ...fromCrewPython]),
  };
}

function difference(a, b) {
  return [...a].filter((key) => !b.has(key)).sort();
}

export function checkConfigEnv(repoRoot) {
  const problems = [];
  const { apiEnv } = collectApiEnv(repoRoot);
  const webEnv = webEnvKeys(repoRoot);
  const apiServiceAllowed = new Set([...apiEnv, "NODE_ENV"]);

  const envExample = parseEnvFileKeys(readFileSync(join(repoRoot, ".env.example"), "utf8"));
  const envExampleAllowed = new Set([...apiEnv, "NODE_ENV", ...webEnv, ...PUBLIC_EXAMPLE_DRIFT]);
  for (const key of difference(envExample, envExampleAllowed)) {
    problems.push(
      `.env.example: ${key} is not read by apps/api/src/config.ts, apps/api/src/server.ts, apps/api/src/abdm/abdm-adapter.ts or apps/web/src`,
    );
  }

  const sovereignExample = parseEnvFileKeys(readFileSync(join(repoRoot, ".env.sovereign.example"), "utf8"));
  const sovereignExpected = new Set([...SOVEREIGN_SUBSET, ...POSTGRES_ENV]);
  for (const key of difference(sovereignExample, sovereignExpected)) {
    problems.push(`.env.sovereign.example: ${key} is not in the sovereign subset/postgres env surface`);
  }
  for (const key of difference(sovereignExpected, sovereignExample)) {
    problems.push(`.env.sovereign.example: missing ${key} (must match the sovereign subset exactly)`);
  }

  for (const file of ["docker-compose.yml", "docker-compose.sovereign.yml"]) {
    const text = readFileSync(join(repoRoot, file), "utf8");
    const body = stripCommentLines(text);
    for (const match of body.matchAll(/\bSANCHO_[A-Z0-9_]*/g)) {
      if (!apiEnv.has(match[0])) problems.push(`${file}: unread SANCHO_* env var present (${match[0]})`);
    }
    if (KNOWN_DEFAULT_SECRET.test(body)) problems.push(`${file}: known default secret value present`);
    for (const [service, env] of parseComposeEnvs(text)) {
      const allowed = service.includes("postgres")
        ? POSTGRES_ENV
        : service.includes("mock")
          ? new Set()
          : apiServiceAllowed;
      for (const key of difference(new Set(env.keys()), allowed)) {
        problems.push(`${file}: service ${service} sets unread env var ${key}`);
      }
      // The sovereign API service is additionally confined to the subset:
      // a read-but-deferred name (the crew seam) stays out until its
      // owning PR widens SOVEREIGN_SUBSET.
      if (file === "docker-compose.sovereign.yml" && allowed === apiServiceAllowed) {
        for (const key of difference(new Set(env.keys()), SOVEREIGN_SUBSET)) {
          problems.push(`${file}: service ${service} sets env var ${key} outside the sovereign subset`);
        }
      }
      for (const [key, value] of env) {
        if (/(PASSWORD|SECRET)$/.test(key) && value.includes(":-")) {
          problems.push(`${file}: service ${service} gives ${key} a known fallback default`);
        }
      }
    }
  }

  const sovereign = parseComposeEnvs(readFileSync(join(repoRoot, "docker-compose.sovereign.yml"), "utf8"));
  const sovereignPostgres = sovereign.get("sancho-postgres");
  if (!sovereignPostgres?.get("POSTGRES_PASSWORD")?.includes("${POSTGRES_PASSWORD:?")) {
    problems.push("docker-compose.sovereign.yml: POSTGRES_PASSWORD must use ${POSTGRES_PASSWORD:?} (fail when unset)");
  }
  if (!sovereignPostgres?.get("POSTGRES_APP_PASSWORD")?.includes("${POSTGRES_APP_PASSWORD:?")) {
    problems.push("docker-compose.sovereign.yml: POSTGRES_APP_PASSWORD must use ${POSTGRES_APP_PASSWORD:?} (fail when unset)");
  }
  const sovereignApi = [...sovereign.entries()].find(([name]) => !name.includes("postgres") && !name.includes("mock"))?.[1];
  if (!sovereignApi?.get("AUTH_JWT_SECRET")?.includes("${AUTH_JWT_SECRET:?")) {
    problems.push("docker-compose.sovereign.yml: AUTH_JWT_SECRET must use ${AUTH_JWT_SECRET:?} (fail when unset)");
  }
  if (!sovereignApi?.get("WEB_ORIGIN")?.includes("${WEB_ORIGIN:?")) {
    problems.push("docker-compose.sovereign.yml: WEB_ORIGIN must use ${WEB_ORIGIN:?} (fail when unset)");
  }
  if (sovereignApi?.get("DEMO_MODE")?.replaceAll('"', "") !== "false") {
    problems.push("docker-compose.sovereign.yml: API service must set DEMO_MODE=false");
  }
  // T7.7 mock seam: the sovereign default must never point at the mock.
  // PROVIDER_MODE falls back to the live-mode default (sarvam) and
  // WHISPER_API_URL carries no mock default; wiring the mock requires
  // the operator to set both explicitly with the profile enabled. The
  // mock service itself is profile-gated, loopback-published, labelled
  // MOCK, and carries no env (config.ts's whisper lane reads its URL
  // from the API service env, never the mock's).
  if (!sovereignApi?.get("PROVIDER_MODE")?.includes("${PROVIDER_MODE:-sarvam}")) {
    problems.push("docker-compose.sovereign.yml: PROVIDER_MODE must default via ${PROVIDER_MODE:-sarvam} (never the mock)");
  }
  if ((sovereignApi?.get("WHISPER_API_URL") ?? "").includes("sancho-inference-mock")) {
    problems.push("docker-compose.sovereign.yml: WHISPER_API_URL must not default to the inference mock");
  }
  const sovereignText = stripCommentLines(readFileSync(join(repoRoot, "docker-compose.sovereign.yml"), "utf8"));
  if (!sovereign.has("sancho-inference-mock")) {
    problems.push("docker-compose.sovereign.yml: sancho-inference-mock service missing (T7.7 mock profile)");
  }
  if (!sovereignText.includes("mock-inference")) {
    problems.push("docker-compose.sovereign.yml: sancho-inference-mock must be gated by the mock-inference profile");
  }
  if (!sovereignText.includes('"127.0.0.1:8000:8000"')) {
    problems.push("docker-compose.sovereign.yml: sancho-inference-mock must publish on loopback only (127.0.0.1:8000)");
  }
  if (!sovereignText.includes("MOCK transcription (sancho-inference-mock)")) {
    problems.push("docker-compose.sovereign.yml: sancho-inference-mock reply must carry the literal MOCK label");
  }

  const demo = parseComposeEnvs(readFileSync(join(repoRoot, "docker-compose.yml"), "utf8"));
  const demoApi = [...demo.entries()].find(([name]) => !name.includes("postgres") && !name.includes("mock"))?.[1];
  if (demoApi?.get("DEMO_MODE")?.replaceAll('"', "") !== "true") {
    problems.push("docker-compose.yml: API service must set DEMO_MODE=true");
  }

  return { problems, apiEnv, webEnv, envExample, sovereignExample };
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const repoRoot = fileURLToPath(new URL("../", import.meta.url));
  const { problems, apiEnv, webEnv } = checkConfigEnv(repoRoot);
  if (problems.length > 0) {
    console.error("config-env check failed:");
    for (const problem of problems) console.error(`- ${problem}`);
    process.exitCode = 1;
  } else {
    console.log(
      `config-env check passed: ${apiEnv.size} API env vars (${[...apiEnv].sort().join(", ")}), ${webEnv.size} web env vars`,
    );
  }
}
