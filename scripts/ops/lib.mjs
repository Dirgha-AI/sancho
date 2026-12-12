#!/usr/bin/env node
/**
 * Shared helpers for the Sancho operations scripts in scripts/ops.
 *
 * Node built-ins only. No network access. Paths written to manifests are always
 * POSIX-style ("db/case.db", "artifacts/report.png") so a backup taken on one
 * platform verifies and restores on another.
 *
 * Sovereign ops config (this port): paths come from CLI flags, then from the
 * SANCHO_BACKUP_* / SANCHO_DELETION_* / SANCHO_PG_DRILL_* env vars below, then
 * from a safe default under the repo root ("backups/"). These scripts read no
 * secret env vars and
 * never print env values — error messages name variables only. Backup/restore
 * copy bytes verbatim, so they are plaintext: see
 * requirePlaintextAcknowledgement(). Deletion-evidence copies and deletes
 * nothing (it hashes and reports only), so it needs no plaintext
 * acknowledgement; its manifests carry basename-only paths.
 *
 * PG drill helpers (this port): loadPgDrillConfig reads non-secret drill
 * settings only (database name, port, container/role names, workdir and
 * artifact paths) — never passwords or connection URLs, which the drill
 * scripts read directly at point of use and never print. The pure chain
 * helpers below (verifyConsentChainLinks, verifyReceiptChainLinks,
 * consentLedgerMatchesConsents) implement the hash-linkage checks the live
 * probes report as PASS/FAIL; they validate structure and digests only, not
 * the core schemas (that stays with the application when its dist exists).
 *
 * KMS drill helpers (this port): loadKmsDrillConfig reads non-secret drill
 * settings only (the dev-KMS key-file env var *names* and NODE_ENV) — never
 * key material, which the live drill generates as throwaway files and reads
 * through the built provider at point of use. validateKmsDrillConfig refuses
 * the drill under NODE_ENV=production: the file-backed provider is
 * dev/test-only and a drill must not bless it for production.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BACKUP_SCHEMA = "sancho.ops.backup.v1";
export const RESTORE_RECEIPT_SCHEMA = "sancho.ops.restore-receipt.v1";
export const TOMBSTONE_SCHEMA = "sancho.ops.tombstone.v1";
export const DELETION_REPORT_SCHEMA = "sancho.ops.deletion-report.v1";

/** Env var naming the default backup parent directory (non-secret path). */
export const BACKUP_DIR_ENV = "SANCHO_BACKUP_DIR";
/** Env var naming the default source database path (non-secret path). */
export const BACKUP_DB_ENV = "SANCHO_BACKUP_DB";
/** Env var naming the default source artifacts directory (non-secret path). */
export const BACKUP_ARTIFACTS_ENV = "SANCHO_BACKUP_ARTIFACTS";
/**
 * Explicit acknowledgement required before a plaintext backup or restore.
 * Must be exactly "1". These scripts copy database bytes verbatim, so a
 * backup of a live store is plaintext until the backup-encryption wrapper
 * lands; use only for synthetic/demo data or with the operator's accepted
 * risk recorded. The acknowledgement value is never printed.
 */
export const ALLOW_PLAINTEXT_ENV = "SANCHO_BACKUP_ALLOW_PLAINTEXT";
/** Env var naming the default deletion-evidence target path (non-secret path). */
export const DELETION_TARGET_ENV = "SANCHO_DELETION_TARGET";
/** Env var naming the default tombstone manifest path (non-secret path). */
export const DELETION_TOMBSTONE_ENV = "SANCHO_DELETION_TOMBSTONE";
/**
 * Env var naming the default output path for deletion-evidence: the tombstone
 * manifest in `tombstone` mode, the post-deletion report in `post` mode.
 */
export const DELETION_OUT_ENV = "SANCHO_DELETION_OUT";
/** Env var naming the disposable drill database (must contain "test"). */
export const PG_DRILL_DB_ENV = "SANCHO_PG_DRILL_DB";
/** Env var naming the drill Postgres loopback port (non-secret). */
export const PG_DRILL_PORT_ENV = "SANCHO_PG_DRILL_PORT";
/** Env var naming the disposable drill container (non-secret). */
export const PG_DRILL_CONTAINER_ENV = "SANCHO_PG_DRILL_CONTAINER";
/** Env var naming the drill owner role (non-secret; password stays out of lib). */
export const PG_DRILL_USER_ENV = "SANCHO_PG_DRILL_USER";
/** Env var naming the restricted RLS drill role (non-secret). */
export const PG_DRILL_APP_ROLE_ENV = "SANCHO_PG_DRILL_APP_ROLE";
/**
 * Env var naming the drill workdir holding seed.json / receipts.json
 * (non-secret path; artifacts record basenames only).
 */
export const PG_DRILL_DIR_ENV = "SANCHO_PG_DRILL_DIR";
/** Env var naming an explicit seed.json path (overrides the workdir join). */
export const PG_DRILL_SEED_ENV = "SANCHO_PG_DRILL_SEED";
/** Env var naming an exported receipt-chain JSON file to verify. */
export const PG_DRILL_RECEIPTS_ENV = "SANCHO_PG_DRILL_RECEIPTS";
/**
 * Explicit acknowledgement required before any live (non-dry-run) drill step.
 * Must be exactly "1". The drill drops and recreates its database inside its
 * own disposable container, so live mode is refused without it. The value is
 * never printed.
 */
export const PG_DRILL_ALLOW_LIVE_ENV = "SANCHO_PG_DRILL_ALLOW_LIVE";
/** Env var naming the dev-KMS primary key file (path only; contents stay out of lib). */
export const DEV_KMS_KEY_FILE_ENV = "SANCHO_DEV_KMS_KEY_FILE";
/** Env var naming retired (decrypt-only) dev-KMS key files, comma-separated paths only. */
export const DEV_KMS_RETIRED_KEY_FILES_ENV = "SANCHO_DEV_KMS_RETIRED_KEY_FILES";
/**
 * Explicit acknowledgement required before any live (non-dry-run) KMS drill
 * step. Must be exactly "1". The live drill writes throwaway key files and a
 * synthetic envelope entirely inside its own temp dir, so live mode is
 * refused without it. The value is never printed.
 */
export const KMS_DRILL_ALLOW_LIVE_ENV = "SANCHO_KMS_DRILL_ALLOW_LIVE";

/** Repo root derived from this file's location (scripts/ops/lib.mjs). */
export function opsRepoRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

/**
 * Default backup parent: $SANCHO_BACKUP_DIR when set and non-blank, else
 * <repo-root>/backups. A relative env value resolves against the cwd.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function defaultBackupDir(env = process.env) {
  const value = env[BACKUP_DIR_ENV];
  return typeof value === "string" && value.trim() !== ""
    ? path.resolve(value.trim())
    : path.join(opsRepoRoot(), "backups");
}

/**
 * Resolve the backup parent directory: explicit CLI value wins, then
 * $SANCHO_BACKUP_DIR, then the safe repo-local default.
 * @param {string|undefined} cliOut
 * @param {NodeJS.ProcessEnv} [env]
 */
export function resolveBackupOutDir(cliOut, env = process.env) {
  return typeof cliOut === "string" && cliOut.trim() !== ""
    ? path.resolve(cliOut.trim())
    : defaultBackupDir(env);
}

/**
 * Load the non-secret ops config from the environment. Reads path vars only;
 * never reads or returns any secret-named variable.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function loadOpsConfig(env = process.env) {
  const blank = (/** @type {string|undefined} */ value) =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  return {
    backupDir: defaultBackupDir(env),
    dbPath: blank(env[BACKUP_DB_ENV]),
    artifactsPath: blank(env[BACKUP_ARTIFACTS_ENV]),
    allowPlaintext: env[ALLOW_PLAINTEXT_ENV] === "1",
  };
}

/**
 * Fail closed unless the operator has explicitly acknowledged plaintext
 * backup/restore with SANCHO_BACKUP_ALLOW_PLAINTEXT=1. The error names the
 * variable only; the supplied value is never echoed. Dry-run callers skip
 * this check because they write nothing.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [action]
 */
export function requirePlaintextAcknowledgement(env = process.env, action = "backup") {
  if (env[ALLOW_PLAINTEXT_ENV] !== "1") {
    throw new Error(
      `refusing ${action}: this copies data in plaintext (no backup encryption in this subset); ` +
        `for synthetic/demo data or accepted risk set ${ALLOW_PLAINTEXT_ENV}=1`,
    );
  }
}

/**
 * Load the non-secret deletion-evidence path config from the environment.
 * Reads path vars only; never reads or returns any secret-named variable.
 * Values are returned trimmed but unresolved (callers resolve them, and a
 * relative value resolves against the cwd).
 * @param {NodeJS.ProcessEnv} [env]
 */
export function loadDeletionConfig(env = process.env) {
  const blank = (/** @type {string|undefined} */ value) =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  return {
    targetPath: blank(env[DELETION_TARGET_ENV]),
    tombstonePath: blank(env[DELETION_TOMBSTONE_ENV]),
    outPath: blank(env[DELETION_OUT_ENV]),
  };
}

/**
 * Resolve where a `post` check re-inspects its target. Tombstone manifests
 * store the target as a basename only (no absolute workstation paths in the
 * artifact), so the post location must come from, in order: an explicit CLI
 * `--target`, then $SANCHO_DELETION_TARGET, then the tombstone file's own
 * directory joined with that basename. A stored absolute value from an older
 * manifest is reduced to its basename by the same rule.
 *
 * @param {string} storedTarget target value recorded in the tombstone manifest
 * @param {string} tombstonePath path of the tombstone manifest being read
 * @param {string|undefined} cliTarget explicit `--target` override, if any
 * @param {NodeJS.ProcessEnv} [env]
 */
export function resolveDeletionPostTarget(storedTarget, tombstonePath, cliTarget, env = process.env) {
  if (typeof cliTarget === "string" && cliTarget.trim() !== "") {
    return path.resolve(cliTarget.trim());
  }
  const fromEnv = env[DELETION_TARGET_ENV];
  if (typeof fromEnv === "string" && fromEnv.trim() !== "") {
    return path.resolve(fromEnv.trim());
  }
  const base =
    typeof storedTarget === "string"
      ? path.basename(storedTarget)
      : "";
  if (base === "" || base === "." || base === path.sep) {
    throw new Error("tombstone manifest has no usable target basename");
  }
  return path.join(path.dirname(path.resolve(tombstonePath)), base);
}

/**
 * Load the non-secret PG drill config from the environment: disposable
 * database/port/container/role names and workdir/artifact paths only. Never
 * reads passwords or connection URLs. Values are trimmed; blanks fall back to
 * the disposable defaults below. Call validatePgDrillConfig before any use —
 * loading never throws, validation fails closed.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function loadPgDrillConfig(env = process.env) {
  const pick = (/** @type {string} */ name, /** @type {string} */ fallback) => {
    const value = env[name];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
  };
  const blank = (/** @type {string} */ name) => {
    const value = env[name];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  };
  return {
    db: pick(PG_DRILL_DB_ENV, "sancho_drill_test"),
    port: pick(PG_DRILL_PORT_ENV, "55432"),
    container: pick(PG_DRILL_CONTAINER_ENV, `sancho-drill-pg-${process.pid}`),
    user: pick(PG_DRILL_USER_ENV, "postgres"),
    appRole: pick(PG_DRILL_APP_ROLE_ENV, "sancho_drill_app"),
    drillDir: blank(PG_DRILL_DIR_ENV),
    seedPath: blank(PG_DRILL_SEED_ENV),
    receiptsPath: blank(PG_DRILL_RECEIPTS_ENV),
    allowLive: env[PG_DRILL_ALLOW_LIVE_ENV] === "1",
  };
}

/**
 * Fail closed on any drill config that is unsafe to automate: the database
 * name must contain "test" (case-insensitive — the drill drops and recreates
 * it), identifiers must be plain [A-Za-z0-9_-], and the port must be numeric
 * in range. Error messages name variables only, never env values beyond the
 * non-secret identifiers the operator themselves supplied for the drill.
 * @param {ReturnType<typeof loadPgDrillConfig>} config
 */
export function validatePgDrillConfig(config) {
  if (!/test/i.test(config.db)) {
    throw new Error(
      `refusing database (name must contain "test"): the drill drops and recreates ${PG_DRILL_DB_ENV}`,
    );
  }
  for (const [label, value] of [
    ["db", config.db],
    ["user", config.user],
    ["appRole", config.appRole],
    ["container", config.container],
  ]) {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) {
      throw new Error(`unsafe ${label} identifier (allowed: letters, digits, underscore, dash)`);
    }
  }
  if (!/^[0-9]+$/.test(config.port)) {
    throw new Error(`${PG_DRILL_PORT_ENV} must be numeric`);
  }
  const port = Number(config.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${PG_DRILL_PORT_ENV} must be between 1 and 65535`);
  }
  return config;
}

/**
 * The ordered PG drill plan (pure). pg-drill.sh prints equivalent steps in
 * dry-run; verify-synthetic.mjs reports the probe steps as PASS/FAIL live.
 * @param {ReturnType<typeof loadPgDrillConfig>} config validated config
 * @returns {string[]}
 */
export function pgDrillPlan(config) {
  return [
    `start disposable postgres:16-alpine container ${config.container} on loopback port ${config.port}, database ${config.db}`,
    "apply schema via scripts/pg-migrate.mjs on the owner connection (app role never runs DDL)",
    `create restricted NOSUPERUSER NOBYPASSRLS role ${config.appRole} with table/sequence grants`,
    "seed synthetic cases + consents (seed.json + receipts.json in the drill workdir, basenames only)",
    "pg_dump -Fc, drop/recreate the drill database, pg_restore into the fresh database",
    "probe: RLS isolation (restricted role as the other tenant sees 0 cases / 0 consent events)",
    "probe: consent-ledger same-transaction outcome (chain verifies; events match stored consents by kind)",
    "probe: receipt chain verify (linkage + hash recompute over the exported/synthetic chain file)",
    "decrypt checks through the built store (synthetic markers present decrypted, absent raw)",
  ];
}

/**
 * Load the non-secret KMS drill config from the environment: whether live
 * mode is acknowledged, plus the dev-KMS key-file env var *values* as paths
 * when the operator supplied them (the drill normally generates its own
 * throwaway keys and needs none). Never reads key material. Loading never
 * throws; call validateKmsDrillConfig before any use — it fails closed.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function loadKmsDrillConfig(env = process.env) {
  const blank = (/** @type {string} */ name) => {
    const value = env[name];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  };
  return {
    allowLive: env[KMS_DRILL_ALLOW_LIVE_ENV] === "1",
    keyFile: blank(DEV_KMS_KEY_FILE_ENV),
    retiredKeyFiles: blank(DEV_KMS_RETIRED_KEY_FILES_ENV),
    nodeEnv: blank("NODE_ENV"),
  };
}

/**
 * Fail closed on a KMS drill config that must not run: the file-backed
 * dev-KMS provider is dev/test-only, so under NODE_ENV=production the drill
 * is refused outright (in dry-run and live alike) rather than blessing that
 * provider for production. The error names the variable only; the supplied
 * value is never echoed beyond the production comparison itself.
 * @param {ReturnType<typeof loadKmsDrillConfig>} config
 */
export function validateKmsDrillConfig(config) {
  if (config.nodeEnv === "production") {
    throw new Error(
      "refusing dev-file KMS drill with NODE_ENV=production: the file-backed dev provider is dev/test-only and must not be used for production (use a managed KMS provider)",
    );
  }
  return config;
}

/**
 * Ordered KMS drill probe ids (pure data). The live drill reports each as a
 * PASS/FAIL line; dry-run prints the same ids from kmsDrillPlan so the two
 * surfaces cannot drift. Keep sovereign-rehearsal/docs wording in sync.
 */
export const KMS_DRILL_PROBES = [
  "envelope_round_trip",
  "retired_key_decrypt_only",
  "new_writes_under_primary",
  "wrong_key_refusal",
  "boot_probe_failure",
];

/**
 * The ordered KMS drill plan (pure). kms-rotation-drill.mjs prints these
 * steps in dry-run; live it reports the matching probes as PASS/FAIL.
 * @param {ReturnType<typeof loadKmsDrillConfig>} config validated config (unused beyond plan shape)
 * @returns {string[]}
 */
export function kmsDrillPlan(config) {
  void config;
  return [
    "generate two throwaway 32-byte dev-KMS key files (A primary, B rotation target) in a temp dir, mode 0600",
    "probe envelope_round_trip: encrypt a synthetic payload under key A via the built CmekManager + dev file provider; envelope names A's key fingerprint, carries no synthetic marker, and decrypts back to the payload",
    "probe retired_key_decrypt_only: rotate the provider (B primary, A retired via SANCHO_DEV_KMS_RETIRED_KEY_FILES) — the key-A envelope still decrypts, and encrypting under the retired key A is refused",
    "probe new_writes_under_primary: a new envelope under the rotated provider names key B, and the key-A envelope is byte-identical afterwards",
    "probe wrong_key_refusal: with key B only (no retired A) the key-A envelope fails closed (throws) and is left unchanged",
    "probe boot_probe_failure: provider construction fails closed when the key-file env var is unset, names a missing file, or the file does not hold exactly 32 bytes — no plaintext fallback",
    "print key fingerprints only (truncated SHA-256 key ids), never key material; remove the temp dir unless --keep",
  ];
}

/**
 * SQL issued by the live read-only probes (single source; verify-synthetic
 * runs these strings and its --dry-run prints them). Tenant values are bound
 * parameters ($1), never interpolated; the tenant setting is transaction-local
 * (`true`), so COMMIT/ROLLBACK discards it.
 */
export const PG_DRILL_PROBE_SQL = {
  tenantContext: "SELECT set_config('app.tenant_id', $1, true)",
  casesCount: "SELECT count(*)::int AS n FROM cases WHERE organization_id = $1",
  consentEventsCount: "SELECT count(*)::int AS n FROM consent_events WHERE org_id = $1",
  consentEventsForOrg: "SELECT record_json FROM consent_events WHERE org_id = $1 ORDER BY seq ASC",
  consentsForCase: "SELECT granted FROM consents WHERE case_id = $1",
  rawCaseColumn: "SELECT record_json::text AS t FROM cases WHERE id = $1",
};

/**
 * Ordered probe list for the drill (pure data). Dry-runs print these ids and
 * SQL without executing anything; the receipt probe is file-based (no SQL).
 * pg-drill.sh prints the same SQL in its dry-run plan — keep the two in sync.
 */
export const PG_DRILL_PROBES = [
  {
    id: "rls_isolation",
    sql: [PG_DRILL_PROBE_SQL.tenantContext, PG_DRILL_PROBE_SQL.casesCount, PG_DRILL_PROBE_SQL.consentEventsCount],
  },
  {
    id: "consent_ledger_same_transaction",
    sql: [PG_DRILL_PROBE_SQL.consentEventsForOrg, PG_DRILL_PROBE_SQL.consentsForCase],
  },
  { id: "receipt_chain_verify", sql: [] },
  { id: "decrypt_marker_absence", sql: [PG_DRILL_PROBE_SQL.rawCaseColumn] },
];

/** Genesis sentinel shared by the consent-event and receipt hash chains. */
export const PG_DRILL_GENESIS_HASH = "0".repeat(64);

/**
 * Pure consent-chain check mirroring the core verifier's structural rules:
 * first event links to genesis, each later event links to its predecessor,
 * no eventId repeats, and every hash recomputes as SHA-256 over the canonical
 * JSON body (all fields except `hash`). Malformed input returns invalid; this
 * never throws. Schema validation (field shapes) remains the core's job when
 * the built dist is available — this is the linkage/digest half.
 * @param {readonly unknown[]} events events in chain (seq) order
 * @returns {{valid: boolean, reason?: string, index?: number, count: number, head: string}}
 */
export function verifyConsentChainLinks(events) {
  const seen = new Set();
  let prevHash = PG_DRILL_GENESIS_HASH;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (
      event === null ||
      typeof event !== "object" ||
      typeof event.eventId !== "string" ||
      typeof event.prevEventHash !== "string" ||
      typeof event.hash !== "string"
    ) {
      return { valid: false, reason: "invalid_event", index, count: events.length, head: prevHash };
    }
    if (seen.has(event.eventId)) {
      return { valid: false, reason: "duplicate_event_id", index, count: events.length, head: prevHash };
    }
    seen.add(event.eventId);
    if (event.prevEventHash !== prevHash) {
      return { valid: false, reason: "prev_hash_mismatch", index, count: events.length, head: prevHash };
    }
    const { hash: _hash, ...body } = event;
    if (sha256Text(canonicalJson(body)) !== event.hash) {
      return { valid: false, reason: "hash_mismatch", index, count: events.length, head: prevHash };
    }
    prevHash = event.hash;
  }
  return { valid: true, count: events.length, head: prevHash };
}

/**
 * Pure receipt-chain check: the first receipt links to genesis, each later
 * receipt's `prev_receipt_hash` equals its predecessor's `hash`, and every
 * hash recomputes over the canonical payload (all fields except `hash` and
 * `signature`). Signatures are NOT verified here — say so wherever this is
 * reported. Malformed input returns invalid; this never throws. An empty
 * chain verifies as genesis-only (count 0).
 * @param {readonly unknown[]} receipts receipts in chain order
 * @returns {{valid: boolean, reason?: string, index?: number, count: number, head: string}}
 */
export function verifyReceiptChainLinks(receipts) {
  let prevHash = PG_DRILL_GENESIS_HASH;
  for (let index = 0; index < receipts.length; index += 1) {
    const receipt = receipts[index];
    if (
      receipt === null ||
      typeof receipt !== "object" ||
      typeof receipt.hash !== "string" ||
      (typeof receipt.prev_receipt_hash !== "string" && typeof receipt.prevReceiptHash !== "string")
    ) {
      return { valid: false, reason: "invalid_receipt", index, count: receipts.length, head: prevHash };
    }
    const prev = typeof receipt.prev_receipt_hash === "string" ? receipt.prev_receipt_hash : receipt.prevReceiptHash;
    if (prev !== prevHash) {
      return { valid: false, reason: "prev_hash_mismatch", index, count: receipts.length, head: prevHash };
    }
    const { hash: _hash, signature: _signature, ...payload } = receipt;
    if (sha256Text(canonicalJson(payload)) !== receipt.hash) {
      return { valid: false, reason: "hash_mismatch", index, count: receipts.length, head: prevHash };
    }
    prevHash = receipt.hash;
  }
  return { valid: true, count: receipts.length, head: prevHash };
}

/**
 * Same-transaction outcome probe (pure half): the PG store appends each
 * consent's ledger event inside the same transaction as the consent record,
 * so after a crash-free run every stored consent has exactly one event and
 * every event has its record. Events carry no consent-record id, so the
 * correspondence is by kind counts for one case: granted/narrowed events pair
 * with granted=true records, withdrawn events with granted=false records.
 * @param {readonly any[]} events ledger events for one case, in chain order
 * @param {readonly any[]} records stored consent records ({granted: boolean})
 * @returns {{valid: boolean, reason?: string, events: number, records: number}}
 */
export function consentLedgerMatchesConsents(events, records) {
  const grantedEvents = events.filter((event) => event?.kind === "granted" || event?.kind === "narrowed").length;
  const withdrawnEvents = events.filter((event) => event?.kind === "withdrawn").length;
  const grantedRecords = records.filter((record) => record?.granted === true).length;
  const withdrawnRecords = records.filter((record) => record?.granted === false).length;
  const valid =
    events.length === records.length &&
    grantedEvents + withdrawnEvents === events.length &&
    grantedEvents === grantedRecords &&
    withdrawnEvents === withdrawnRecords;
  return {
    valid,
    ...(valid ? {} : { reason: "ledger_consent_mismatch" }),
    events: events.length,
    records: records.length,
  };
}

/** Current UTC timestamp, ISO-8601 with milliseconds. */
export function isoNow() {
  return new Date().toISOString();
}

/** Compact UTC stamp for folder names, e.g. "20261208-213000". */
export function stampNow() {
  const iso = new Date().toISOString();
  return `${iso.slice(0, 10).replaceAll("-", "")}-${iso.slice(11, 19).replaceAll(":", "")}`;
}

/** @param {Buffer|string} bytes */
export function sha256Bytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** @param {string} text */
export function sha256Text(text) {
  return sha256Bytes(Buffer.from(text, "utf8"));
}

/** Streaming SHA-256 of a file's bytes. @param {string} file */
export async function sha256File(file) {
  const hash = createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return hash.digest("hex");
}

/**
 * Deterministic JSON: object keys sorted at every level, arrays keep order.
 * Used for tombstone digests so the digest does not depend on key insertion order.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** @param {string} target */
export async function pathExists(target) {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

/**
 * Recursively list regular files and directories below root, sorted by name.
 * Symlinks and special files are rejected rather than silently followed.
 * When root is a file, it is returned as a single entry named after its basename.
 *
 * @param {string} root
 * @returns {Promise<{files: Array<{path: string, abs: string, size: number}>, dirs: string[]}>}
 */
export async function walkTree(root) {
  const rootInfo = await lstat(root);
  if (rootInfo.isSymbolicLink()) {
    throw new Error(`symlink not supported: ${root}`);
  }
  if (rootInfo.isFile()) {
    return { files: [{ path: path.basename(root), abs: root, size: rootInfo.size }], dirs: [] };
  }
  if (!rootInfo.isDirectory()) {
    throw new Error(`unsupported file type: ${root}`);
  }

  const files = [];
  const dirs = [];

  /** @param {string} dir @param {string} rel */
  async function visit(dir, rel) {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const relPath = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        throw new Error(`symlink not supported: ${abs}`);
      }
      if (entry.isDirectory()) {
        dirs.push(relPath);
        await visit(abs, relPath);
      } else if (entry.isFile()) {
        const info = await stat(abs);
        files.push({ path: relPath, abs, size: info.size });
      } else {
        throw new Error(`unsupported file type: ${abs}`);
      }
    }
  }

  await visit(root, "");
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  dirs.sort();
  return { files, dirs };
}

/**
 * Join a manifest-relative path onto a root directory, refusing absolute paths
 * and any path that would escape the root (zip-slip protection).
 *
 * @param {string} root
 * @param {string} rel
 */
export function safeJoin(root, rel) {
  if (typeof rel !== "string" || rel.length === 0) {
    throw new Error("invalid manifest path: empty");
  }
  if (path.isAbsolute(rel)) {
    throw new Error(`invalid manifest path (absolute): ${rel}`);
  }
  const base = path.resolve(root);
  const abs = path.resolve(base, rel);
  if (abs !== base && !abs.startsWith(base + path.sep)) {
    throw new Error(`invalid manifest path (escapes root): ${rel}`);
  }
  return abs;
}

/**
 * Minimal cross-platform CLI parser.
 *
 * @param {string[]} argv
 * @param {{options?: string[], flags?: string[]}} spec
 * @returns {Record<string, unknown> & {_: string[]}}
 */
export function parseCli(argv, { options = [], flags = [] } = {}) {
  /** @type {Record<string, unknown> & {_: string[]}} */
  const parsed = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      parsed._.push(...argv.slice(index + 1));
      break;
    }
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (flags.includes(name)) {
        parsed[name] = true;
      } else if (options.includes(name)) {
        const value = eq === -1 ? argv[index + 1] : arg.slice(eq + 1);
        if (value === undefined) {
          throw new Error(`--${name} needs a value`);
        }
        parsed[name] = value;
        if (eq === -1) {
          index += 1;
        }
      } else {
        throw new Error(`unknown option --${name}`);
      }
    } else {
      parsed._.push(arg);
    }
  }
  return parsed;
}

/** @param {number} bytes */
export function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unit = units[0];
  for (let index = 1; index < units.length && value >= 1024; index += 1) {
    value /= 1024;
    unit = units[index];
  }
  return `${value.toFixed(1)} ${unit}`;
}

/**
 * Write JSON with exclusive-create semantics: refuses to overwrite an existing file.
 * @param {string} file
 * @param {unknown} value
 */
export async function writeJsonExclusive(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
}

/**
 * Verify a backup folder against its manifest.json.
 *
 * Checks every manifest entry for presence, regular-file type, exact size and
 * SHA-256, rejects extra files, duplicate entries and inconsistent totals.
 *
 * @param {string} backupDir
 * @returns {Promise<{
 *   ok: boolean,
 *   manifest: any,
 *   manifestPath: string,
 *   manifestSize: number,
 *   manifestSha256: string,
 *   results: Array<{path: string, status: "PASS"|"FAIL", reason?: string, size?: number}>,
 *   extras: string[],
 *   manifestErrors: string[],
 * }>}
 */
export async function verifyBackup(backupDir) {
  const root = path.resolve(backupDir);
  const manifestPath = path.join(root, "manifest.json");
  const manifestBytes = await readFile(manifestPath);
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(`${manifestPath} is not valid JSON`);
  }
  if (!manifest || manifest.schema !== BACKUP_SCHEMA) {
    throw new Error(`${manifestPath} is not a ${BACKUP_SCHEMA} manifest`);
  }
  if (!Array.isArray(manifest.files)) {
    throw new Error(`${manifestPath} has no files array`);
  }

  /** @type {Array<{path: string, status: "PASS"|"FAIL", reason?: string, size?: number}>} */
  const results = [];
  const seen = new Set();
  const manifestErrors = [];

  for (const entry of manifest.files) {
    const label = entry && typeof entry.path === "string" ? entry.path : "<invalid>";
    if (
      !entry ||
      typeof entry.path !== "string" ||
      entry.path.length === 0 ||
      !Number.isInteger(entry.size) ||
      entry.size < 0 ||
      typeof entry.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(entry.sha256)
    ) {
      results.push({ path: label, status: "FAIL", reason: "invalid manifest entry" });
      continue;
    }
    if (seen.has(entry.path)) {
      results.push({ path: entry.path, status: "FAIL", reason: "duplicate manifest entry" });
      continue;
    }
    seen.add(entry.path);

    let abs;
    try {
      abs = safeJoin(root, entry.path);
    } catch (error) {
      results.push({ path: entry.path, status: "FAIL", reason: error.message });
      continue;
    }

    let info;
    try {
      info = await lstat(abs);
    } catch {
      results.push({ path: entry.path, status: "FAIL", reason: "missing from backup" });
      continue;
    }
    if (!info.isFile()) {
      results.push({ path: entry.path, status: "FAIL", reason: "not a regular file" });
      continue;
    }

    const reasons = [];
    if (info.size !== entry.size) {
      reasons.push(`size ${info.size} != manifest ${entry.size}`);
    }
    const digest = await sha256File(abs);
    if (digest !== entry.sha256) {
      reasons.push(`sha256 ${digest} != manifest ${entry.sha256}`);
    }
    if (reasons.length > 0) {
      results.push({ path: entry.path, status: "FAIL", reason: reasons.join("; "), size: info.size });
    } else {
      results.push({ path: entry.path, status: "PASS", size: info.size });
    }
  }

  const tree = await walkTree(root);
  const extras = tree.files
    .map((file) => file.path)
    .filter((rel) => rel !== "manifest.json" && !seen.has(rel))
    .sort();

  if (manifest.totals !== undefined) {
    const expectedFiles = manifest.files.length;
    const expectedBytes = manifest.files.reduce(
      (total, entry) => total + (entry && Number.isInteger(entry.size) ? entry.size : 0),
      0,
    );
    if (manifest.totals.files !== expectedFiles) {
      manifestErrors.push(`totals.files ${manifest.totals.files} != ${expectedFiles} manifest entries`);
    }
    if (manifest.totals.bytes !== expectedBytes) {
      manifestErrors.push(`totals.bytes ${manifest.totals.bytes} != ${expectedBytes} bytes in manifest`);
    }
  }

  const ok =
    results.every((result) => result.status === "PASS") &&
    extras.length === 0 &&
    manifestErrors.length === 0;

  return {
    ok,
    manifest,
    manifestPath,
    manifestSize: manifestBytes.length,
    manifestSha256: sha256Bytes(manifestBytes),
    results,
    extras,
    manifestErrors,
  };
}
