import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { DEMO_TENANT_CONTEXT } from "@sancho/core";
import { canonicalPublicKeyPem, type SigningKeyPair } from "@sancho/governance";
import type { AuditLedgerStore } from "./audit/audit-ledger.js";
import { resolveAuditLedger } from "./audit/audit-ledger-resolution.js";
import { bootRefusedLogLine, emitConfigApplied } from "./audit/startup-audit.js";
import { auditLedgerFor, createApp, type AppDeps } from "./app.js";
import { resolveTrustedClinicianKeys } from "./clinician-trusted-keys.js";
import { loadConfig, loadDotEnv, ConfigError, DELETION_PG_CONNECTION_STRING_ENV } from "./config.js";
import {
  LocalKmsKeyProvider,
  LocalKmsProviderError,
  resolveLocalKmsProvider,
} from "./crypto/local-kms-provider.js";
import { seedDemoCasesForConfig } from "./demo-seed.js";
import { securityHeadersFor } from "./middleware/security-headers.js";
import { registerWebShell } from "./web-shell.js";
import { parseSmartClientsJson, parseSmartLaunchContextsJson } from "./smart/config.js";
import {
  resolveApprovalReceiptTrust,
  signingKeyPairFromPrivateKeyPem,
} from "./governance/receipt-issuance.js";
import { resolveOptInReceiptSigning } from "./family/receipts.js";
import { JsonFileCaseStore, MemoryCaseStore, type CaseStore } from "./store/case-store.js";
import {
  JsonFileDeletionRequestStore,
  MemoryDeletionRequestStore,
  type DeletionRequestStore,
} from "./store/deletion-store.js";
import { runDeletionPurgeWorker } from "./store/deletion-purge-worker.js";
import {
  createDeletionWorkerScheduler,
  resolveDeletionWorkerIntervalMs,
  type DeletionWorkerHandle,
} from "./store/deletion-worker-scheduler.js";
import { createPgPool, type PgPoolHandle } from "./store/pg-pool-factory.js";
import { PostgresAuditLedgerStore } from "./store/postgres-audit-ledger-store.js";
import { PostgresDeletionRequestStore } from "./store/postgres-deletion-request-store.js";
import { PostgresRlsCaseStore } from "./store/postgres-rls-store.js";
import { SqliteCaseStore } from "./store/sqlite-case-store.js";
import {
  JsonFileRuleOverrideLogStore,
  type RuleOverrideLogStore,
} from "./cds/override-log.js";
import { JsonFileReviewStore, MemoryReviewStore, type ReviewStore } from "./review/review-store.js";

// apps/api/src and apps/api/dist are both three levels below the repository root.
loadDotEnv(new URL("../../../.env", import.meta.url));

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (error instanceof ConfigError) {
    // E5 PR3 `boot_refused`: structured startup line (reason enum + booleans
    // only, never the config value/error text) preceding the fail-closed exit.
    console.error(bootRefusedLogLine("config_invalid", { config_invalid: true }));
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}

/**
 * Reads the trusted clinician public keys from the environment (W5).
 * Blank/unset: no trusted keys plus one loud warning line (demo-safe; the
 * sovereign compose default is blank and must keep booting). Non-blank but
 * invalid: `boot_refused` line and exit 1, instead of silently yielding no
 * trusted keys. Parsing lives in clinician-trusted-keys.ts so it is testable.
 */
function trustedClinicianKeys(): string[] {
  return resolveTrustedClinicianKeys(process.env.CLINICIAN_TRUSTED_KEYS, {
    warn: (line) => console.warn(line),
    refuse: (line, message) => {
      console.error(line);
      console.error(message);
      process.exit(1);
    },
  });
}

/**
 * Reads the receipt signing key from the environment. Unset means the app generates an ephemeral pair.
 * An invalid value fails startup closed here, rather than failing the first approval request.
 */
function receiptSigningKeyPair(): SigningKeyPair | undefined {
  const raw = process.env.RECEIPT_SIGNING_PRIVATE_KEY_PEM;
  if (raw === undefined || raw.trim() === "") return undefined;
  try {
    return signingKeyPairFromPrivateKeyPem(raw);
  } catch {
    console.error(bootRefusedLogLine("receipt_key_invalid", { receipt_key_invalid: true }));
    console.error("RECEIPT_SIGNING_PRIVATE_KEY_PEM must be a valid Ed25519 private key");
    process.exit(1);
  }
}

const receiptSigningKeys = receiptSigningKeyPair();

/**
 * Reads the dedicated opt-in receipt signing key (F3), same fail-closed
 * posture as the receipt key: unset means fall back to the receipt key
 * when pinned (see resolveOptInReceiptSigning), invalid refuses startup.
 */
function optInSigningKeyPair(): SigningKeyPair | undefined {
  const raw = process.env.SANCHO_OPTIN_SIGNING_PRIVATE_KEY_PEM;
  if (raw === undefined || raw.trim() === "") return undefined;
  try {
    return signingKeyPairFromPrivateKeyPem(raw);
  } catch {
    console.error(bootRefusedLogLine("receipt_key_invalid", { receipt_key_invalid: true }));
    console.error("SANCHO_OPTIN_SIGNING_PRIVATE_KEY_PEM must be a valid Ed25519 private key");
    process.exit(1);
  }
}

const optInSigningKeys = optInSigningKeyPair();
const optInReceiptSigning = resolveOptInReceiptSigning(optInSigningKeys, receiptSigningKeys);

/**
 * X15 receipt trust pinning: the expected Ed25519 public key approval
 * receipts must verify under. An explicit RECEIPT_PINNED_PUBLIC_KEY_PEM pin
 * wins (canonicalised here; malformed refuses startup like the signing key);
 * otherwise the configured signing key's public half is the pin. Resolution
 * into store trust options lives in receipt-issuance.ts: live mode without
 * either refuses embedded-key receipts, demo mode keeps embedded checks.
 */
function receiptPinnedPublicKey(): string | undefined {
  const raw = process.env.RECEIPT_PINNED_PUBLIC_KEY_PEM;
  if (raw === undefined || raw.trim() === "") return undefined;
  try {
    return canonicalPublicKeyPem(raw);
  } catch {
    console.error(bootRefusedLogLine("receipt_key_invalid", { receipt_key_invalid: true }));
    console.error("RECEIPT_PINNED_PUBLIC_KEY_PEM must be a valid Ed25519 public key");
    process.exit(1);
  }
}

const receiptTrust = resolveApprovalReceiptTrust({
  demoMode: config.demoMode,
  pinnedPublicKey: receiptPinnedPublicKey(),
  signingPublicKey: receiptSigningKeys?.publicKeyPem,
});
if (!config.demoMode && receiptTrust.expectedPublicKey === undefined) {
  console.warn(
    "WARNING: live mode has no pinned receipt public key (set RECEIPT_PINNED_PUBLIC_KEY_PEM or RECEIPT_SIGNING_PRIVATE_KEY_PEM); approval receipts will be refused until one is pinned.",
  );
}
// Resolved before any store is opened or demo cases are seeded, so an
// invalid CLINICIAN_TRUSTED_KEYS refuses startup with no side effects.
const clinicianTrustedKeys = trustedClinicianKeys();
if (receiptSigningKeys === undefined) {
  console.log(
    "Receipt signing uses an ephemeral key for this process; set RECEIPT_SIGNING_PRIVATE_KEY_PEM to pin it.",
  );
}
if (!config.demoMode && optInReceiptSigning === undefined) {
  console.warn(
    "WARNING: opt-in receipts use an ephemeral key for this process (set SANCHO_OPTIN_SIGNING_PRIVATE_KEY_PEM, or pin RECEIPT_SIGNING_PRIVATE_KEY_PEM to reuse it); prior opt-in receipts will not verify after a restart.",
  );
}

let store: CaseStore;
let auditLedger: AuditLedgerStore | undefined;
let overrideLogStore: RuleOverrideLogStore | undefined;
let deletionStore: DeletionRequestStore | undefined;
let deletionPgPool: PgPoolHandle | undefined;
let sharedPgPool: PgPoolHandle | undefined;
try {
  // DATABASE_URL was already validated in loadConfig (presence + shape, never stored).
  // Postgres case store: build the pool via the dynamic pg loader (same factory as the
  // deletion register below) and hand it to PostgresRlsCaseStore. The connection string
  // is read from the environment at this point only and is never logged. Boot runs no
  // DDL — the operator applies apps/api/src/store/postgres-schema.sql first (the
  // sovereign compose init scripts do this on a fresh volume). Any failure here fails
  // startup closed in the catch below — never a silent fallback to another store.
  if (config.caseStore === "postgres") {
    const connectionString =
      [process.env.DATABASE_URL ?? "", process.env.SANCHO_DATABASE_URL ?? ""].find((v) => v.trim().length > 0) ?? "";
    if (connectionString.trim() === "") {
      throw new Error("DATABASE_URL is required when CASE_STORE=postgres");
    }
    const pool = await createPgPool(connectionString.trim());
    sharedPgPool = pool;
    store = new PostgresRlsCaseStore(pool, { receiptTrust });
  } else {
    store =
      config.caseStore === "sqlite"
        ? new SqliteCaseStore(resolve(config.sqlitePath), { receiptTrust })
        : config.caseStore === "json" || config.caseStore === "file"
          ? new JsonFileCaseStore(pathToFileURL(join(config.dataDir, "cases.json")), { receiptTrust })
          : new MemoryCaseStore({ receiptTrust });
  }
  // W13 ledger durability: a non-blank SANCHO_AUDIT_LEDGER_PATH selects a
  // JsonFileAuditLedgerStore at that path for ANY case-store kind (incl.
  // postgres/sqlite/memory), not only json/file. Blank keeps the historical
  // behaviour (json/file sibling ledger, otherwise in-memory) plus one loud
  // warning line for sqlite/postgres. Resolution lives in
  // audit/audit-ledger-resolution.ts so it is testable.
  const auditLedgerStore = (process.env.SANCHO_AUDIT_LEDGER_STORE ?? "").trim().toLowerCase();
  if (auditLedgerStore === "postgres") {
    const connectionString =
      [process.env.DATABASE_URL ?? "", process.env.SANCHO_DATABASE_URL ?? ""].find((v) => v.trim().length > 0) ?? "";
    if (connectionString.trim() === "") {
      throw new Error("DATABASE_URL is required when SANCHO_AUDIT_LEDGER_STORE=postgres");
    }
    const pool = sharedPgPool ?? (await createPgPool(connectionString.trim()));
    sharedPgPool = sharedPgPool ?? pool;
    auditLedger = new PostgresAuditLedgerStore(pool);
  } else if (auditLedgerStore !== "") {
    throw new Error("SANCHO_AUDIT_LEDGER_STORE must be postgres when set");
  } else {
    auditLedger = resolveAuditLedger(
      {
        caseStore: config.caseStore,
        auditLedgerPath: process.env.SANCHO_AUDIT_LEDGER_PATH,
        dataDir: config.dataDir,
      },
      { warn: (line) => console.warn(line) },
    );
  }
  // SA11 override log durability: an explicit SANCHO_CDS_OVERRIDE_LOG_PATH
  // selects a JSON file for any store kind; otherwise durable case stores get
  // a sibling file in DATA_DIR and the ephemeral memory store stays in-memory.
  const overrideLogPath = (process.env.SANCHO_CDS_OVERRIDE_LOG_PATH ?? "").trim();
  if (overrideLogPath !== "") {
    overrideLogStore = new JsonFileRuleOverrideLogStore(pathToFileURL(resolve(overrideLogPath)));
  } else if (config.caseStore !== "memory") {
    overrideLogStore = new JsonFileRuleOverrideLogStore(
      pathToFileURL(join(config.dataDir, "cds-overrides.json")),
    );
  }
  if (config.deletionStorePostgresRequested) {
    // SANCHO_DELETION_STORE=postgres (validated in loadConfig): build the register's pool via the dynamic
    // pg loader and hand it to createApp as AppDeps.deletionPostgresPool. The operator must have applied
    // deploy/db/deletion-requests.sql first (boot runs no DDL). Missing/invalid env or a missing driver
    // fails startup closed here — never a silent fallback to the memory/JSON register. The connection
    // string is read from the environment at this point only (config never stores it) and is never logged.
    const connectionString = (process.env[DELETION_PG_CONNECTION_STRING_ENV] ?? "").trim();
    if (connectionString === "") {
      throw new Error(`${DELETION_PG_CONNECTION_STRING_ENV} is required when SANCHO_DELETION_STORE=postgres`);
    }
    deletionPgPool = await createPgPool(connectionString);
  } else {
    // The deletion register is a sidecar beside the case data, never inside the case file. Persistent case stores
    // (json/file/sqlite) get the JSON register; the memory case store gets the memory register. An unreadable
    // register file fails startup here, in the same fail-closed block as the case store.
    deletionStore =
      config.caseStore === "memory"
        ? new MemoryDeletionRequestStore()
        : new JsonFileDeletionRequestStore(pathToFileURL(join(config.dataDir, "deletion-requests.json")));
  }
  // The deletion purge scheduler starts below (X13), once the app and its
  // ledger exist: it sweeps verified/purging register entries (crash resumes
  // and registers verified without a synchronous DELETE purge).
} catch (error) {
  // E5 PR3 `boot_refused` for the store/postgres startup refusals.
  console.error(
    config.caseStore === "postgres" || config.deletionStorePostgresRequested
      ? bootRefusedLogLine("postgres_store_unavailable", { postgres_store: true, store_unavailable: true })
      : bootRefusedLogLine("store_unavailable", { store_unavailable: true }),
  );
  // The store error names the problem only. It never includes the file contents.
  console.error(error instanceof Error ? error.message : "case store could not start");
  process.exit(1);
}

// CMEK claims envelope protection, so enabling it without a KMS provider refuses
// to start instead of silently storing payloads unencrypted. Embedders wire a
// KMS provider or CmekManager through AppDeps (see createApp). The standalone
// server resolves the local key-file provider (X16): SANCHO_CMEK_ENABLED=true
// with SANCHO_KMS_KEY_FILE (0600, exactly 32 bytes) boots sovereign, with
// managed-cloud providers remaining embedder seams. Resolution lives in
// crypto/local-kms-provider.ts so it is testable; errors name env vars only.
const cmekDeps: { kms?: LocalKmsKeyProvider; cmekKeyId?: string } = {};
if (config.cmekEnabled) {
  try {
    const resolved = resolveLocalKmsProvider(process.env, process.env.CMEK_KEY_ID);
    cmekDeps.kms = resolved.provider;
    cmekDeps.cmekKeyId = resolved.keyId;
    // The fingerprint is a public SHA-256 prefix of the key, never key material.
    console.log(`CMEK local KMS enabled (key fingerprint ${resolved.provider.keyId})`);
  } catch (error) {
    if (error instanceof LocalKmsProviderError && error.posture === "missing") {
      console.error(bootRefusedLogLine("cmek_provider_missing", { cmek_enabled: true, kms_unavailable: true }));
    } else {
      console.error(bootRefusedLogLine("cmek_provider_invalid", { cmek_enabled: true, kms_unavailable: true }));
    }
    console.error(
      error instanceof Error
        ? error.message
        : "SANCHO_CMEK_ENABLED requires a valid local KMS key file",
    );
    process.exit(1);
  }
}

// R1: the synthetic demo fixture is seeded only into the ephemeral memory
// store. On a durable (real) store path it is skipped with a loud warning —
// fixtures never reach json/file/sqlite/postgres data — and live mode never
// seeds. Resolution lives in demo-seed.ts so it is testable.
const demoSeedResult = await seedDemoCasesForConfig(store, {
  demoMode: config.demoMode,
  caseStore: config.caseStore,
});
if (config.demoMode && demoSeedResult.skippedReason === "durable_store") {
  console.warn(
    `WARNING: demo seed skipped (CASE_STORE=${config.caseStore}); synthetic demo fixtures are never written to a durable store — use CASE_STORE=memory for demo mode.`,
  );
}

// Exactly one deletion-register dep reaches createApp: the env-selected
// Postgres pool when requested, otherwise the derived memory/JSON store.
const deletionRegisterDeps: Pick<AppDeps, "deletionStore" | "deletionPostgresPool"> =
  deletionPgPool !== undefined
    ? { deletionPostgresPool: deletionPgPool }
    : { deletionStore: deletionStore as DeletionRequestStore };

const smartConfigured =
  config.smartClientsJsonPresent ||
  config.smartLaunchContextsJsonPresent ||
  config.smartIssuerUrl !== undefined ||
  config.smartFhirBaseUrl !== undefined;
const smartIssuer = config.smartIssuerUrl ?? config.oidcIssuerUrl ?? "https://sancho.local";
const smartOptions = smartConfigured
  ? {
      issuer: smartIssuer,
      fhirBaseUrl: config.smartFhirBaseUrl ?? `${smartIssuer}/fhir`,
      clients: parseSmartClientsJson(process.env.SMART_CLIENTS_JSON),
      launchContexts: parseSmartLaunchContextsJson(process.env.SMART_LAUNCH_CONTEXT_JSON),
      ...(config.smartStandalonePatientId === undefined
        ? {}
        : { standalonePatientId: config.smartStandalonePatientId }),
    }
  : undefined;

// Persisted clinician pack-review state: memory for the ephemeral memory
// case store, a JSON sidecar beside case data for durable stores. A malformed
// review file refuses startup (JsonFileReviewStore throws).
const reviewStore: ReviewStore =
  config.caseStore === "memory"
    ? new MemoryReviewStore()
    : new JsonFileReviewStore(pathToFileURL(join(config.dataDir, "reviews.json")));

const app = createApp(
  {
    demoMode: config.demoMode,
    demoAutoConsent: config.demoAutoConsent,
    webOrigin: config.webOrigin,
    cspMode: config.cspMode,
    trustProxy: config.trustProxy,
    metricsEnabled: config.metricsEnabled,
    jwtSecret: process.env.AUTH_JWT_SECRET,
    jwtIssuer: config.authJwtIssuer,
    // X5 OIDC (all optional; blank keeps the shared-secret HS256 path only).
    // OIDC_JWKS_JSON is read here like AUTH_JWT_SECRET and never stored/logged.
    oidcIssuerUrl: config.oidcIssuerUrl,
    oidcJwksJson: process.env.OIDC_JWKS_JSON,
    oidcAudience: config.oidcAudience,
    oidcRolesClaim: config.oidcRolesClaim,
    oidcOrgClaim: config.oidcOrgClaim,
    oidcClientId: config.oidcClientId,
    oidcClientSecret: process.env.OIDC_CLIENT_SECRET,
    oidcRedirectUri: config.oidcRedirectUri,
    oidcScopes: config.oidcScopes,
    sessionTtlSeconds: config.sessionTtlSeconds,
    mfaRequired: config.mfaRequired,
    ...(smartOptions === undefined ? {} : { smart: smartOptions }),
    providerMode: config.providerMode,
    openrouterKey: process.env.OPENROUTER_API_KEY,
    nebiusKey: process.env.NEBIUS_API_TOKEN,
    nebiusModel: config.nebiusModel,
    geminiKey: process.env.GEMINI_API_KEY,
    geminiModel: config.geminiModel,
    dirghaCrewUrl: config.dirghaCrewUrl,
    // The voice lane remains unavailable until the red-flag pack and prompts
    // have qualified clinical review. It cannot be enabled by environment config.
    livekit: null,
    trustedClinicianKeys: clinicianTrustedKeys,
    trustedReviewerKeys: clinicianTrustedKeys,
    receiptSigningKeyPair: receiptSigningKeys,
  },
  {
    sarvamKey: process.env.SARVAM_API_KEY,
    smallestKey: process.env.SMALLEST_API_KEY,
    whisperApiKey: process.env.WHISPER_API_KEY,
    whisperApiUrl: process.env.WHISPER_API_URL,
    wisprflowKey: process.env.WISPRFLOW_API_KEY,
    wisprflowApiUrl: process.env.WISPRFLOW_API_URL,
    openrouterKey: process.env.OPENROUTER_API_KEY,
    nebiusKey: process.env.NEBIUS_API_TOKEN,
    nebiusModel: config.nebiusModel,
    geminiKey: process.env.GEMINI_API_KEY,
    geminiModel: config.geminiModel,
    dirghaCrewUrl: config.dirghaCrewUrl,
    crewAuthToken: process.env.DIRGHA_CREW_AUTH_TOKEN?.trim() || undefined,
    ...(optInReceiptSigning === undefined ? {} : { optInReceiptSigning }),
    store,
    auditLedger,
    ...(overrideLogStore === undefined ? {} : { overrideLogStore }),
    reviewStore,
    ...deletionRegisterDeps,
    ...cmekDeps,
    logSink: (line) => console.log(line),
  },
);

// E5 PR3 `config_applied`: non-secret boot posture booleans to the ledger's
// sentinel partition (fail-open; see startup-audit.ts).
const bootLedger = auditLedgerFor(app);
if (bootLedger !== undefined) {
  void emitConfigApplied(bootLedger, Date.now, {
    demoMode: config.demoMode,
    cmekEnabled: config.cmekEnabled,
    caseStore: config.caseStore,
    databaseUrlPresent: config.databaseUrlPresent,
    sarvamKeyPresent: config.sarvamKeyPresent,
    whisperKeyPresent: config.whisperKeyPresent,
    wisprflowKeyPresent: config.wisprflowKeyPresent,
    geminiKeyPresent: config.geminiKeyPresent,
    authJwtSecretPresent: config.authJwtSecretPresent,
    dirghaCrewUrlPresent: config.dirghaCrewUrlPresent,
  });
}

// X13: deletion purge scheduler (started here, in the standalone server only —
// `createApp` embedders keep owning their own loop). Tenants are re-enumerated
// from the case store on every pass (live + tombstoned organisations, plus the
// demo tenant in demo mode), so tenants created after boot are swept without a
// restart. The first pass runs at startup to resume any entry a crashed run
// left `purging`. Purge audit rows go to the app ledger directly (the
// catalogue fallback: exactly once, no second platform-sink write). Failures
// log the error message only (store errors are PHI-free by construction) and
// the scheduler backs off; an *invalid interval env* refuses startup instead.
const schedulerDeletionStore: DeletionRequestStore | undefined =
  deletionStore ?? (deletionPgPool !== undefined ? new PostgresDeletionRequestStore(deletionPgPool) : undefined);
let deletionScheduler: DeletionWorkerHandle | undefined;
if (schedulerDeletionStore !== undefined) {
  const enumerateDeletionTenants = async (): Promise<readonly string[]> => {
    const tenants = new Set<string>();
    if (store.organizationIds !== undefined) {
      for (const organizationId of await store.organizationIds()) tenants.add(organizationId);
    }
    if (config.demoMode) tenants.add(DEMO_TENANT_CONTEXT.organizationId);
    return [...tenants];
  };
  try {
    deletionScheduler = createDeletionWorkerScheduler({
      deps: {
        caseStore: store,
        deletionStore: schedulerDeletionStore,
        ...(receiptSigningKeys === undefined
          ? {}
          : { certificateSigner: { keys: receiptSigningKeys, keyLabel: "receipt-signing-key" } }),
        ...(bootLedger === undefined ? {} : { auditLedger: bootLedger }),
        now: () => new Date(),
      },
      organizationIds: await enumerateDeletionTenants(),
      intervalMs: resolveDeletionWorkerIntervalMs(process.env),
      runImmediatelyOnStart: true,
      runOnce: async (deps) => runDeletionPurgeWorker(deps, { organizationIds: await enumerateDeletionTenants() }),
      onError: (error) =>
        console.error(`deletion worker pass failed: ${error instanceof Error ? error.message : "unknown error"}`),
    });
    deletionScheduler.start();
  } catch (error) {
    console.error(bootRefusedLogLine("store_unavailable", { store_unavailable: true }));
    console.error(error instanceof Error ? error.message : "deletion worker could not start");
    process.exit(1);
  }
}
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    void deletionScheduler?.stop().then(() => process.exit(0));
  });
}

// Serve the built web app from the same origin when it exists, so a single
// container (Docker / production) serves both the UI and the /v1 API. In dev the
// web runs on Vite with a /v1 proxy and apps/web/dist is absent, so this is skipped.
// The path is the same from apps/api/src and apps/api/dist: two levels up to apps/, then web/dist.
const webDist = fileURLToPath(new URL("../../web/dist/", import.meta.url));
let indexHtml: string | null = null;
try {
  indexHtml = readFileSync(join(webDist, "index.html"), "utf8");
} catch {
  indexHtml = null;
}
if (indexHtml !== null) {
  registerWebShell(app, {
    webDist,
    indexHtml,
    headers: securityHeadersFor("app", {
      mode: config.cspMode,
      idpOrigin: config.cspIdpOrigin,
      deployedHttps: config.webOrigin.startsWith("https://"),
    }),
  });
}

const hostname = process.env.HOST ?? "127.0.0.1";
serve({
  fetch: app.fetch,
  hostname,
  port: config.apiPort,
});

console.log(
  `Sancho API listening on ${hostname}:${config.apiPort} (demo mode ${config.demoMode ? "on" : "off"})`,
);
