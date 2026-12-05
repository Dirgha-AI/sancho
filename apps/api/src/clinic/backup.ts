import { randomBytes } from "node:crypto";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { z } from "zod";
import { StoredAccounts } from "./identity.js";
import { canonicalJson, sha256Hex, verifyReceipt, type ApprovalReceipt } from "./receipts.js";

const GZIP_LIMIT = 1_073_741_824;
const SHA256 = /^[a-f0-9]{64}$/;
/** Format 2 adds the box's FHIR store. Format 1 archives predate it and are refused rather than restored short. */
const BUNDLE_VERSION = 2;

const EncodedDatabase = z.strictObject({
  sha256: z.string().regex(SHA256),
  base64: z.string().min(1),
});
type EncodedDatabase = z.infer<typeof EncodedDatabase>;

const BackupBundle = z.strictObject({
  format: z.literal("sancho-clinic-backup"),
  version: z.literal(BUNDLE_VERSION),
  createdAtISO: z.string().min(1).max(64),
  database: EncodedDatabase,
  /** The FHIR store, or null when the box had none at backup time. Never omitted, so a restore cannot forget it. */
  fhirDatabase: EncodedDatabase.nullable(),
  accounts: StoredAccounts,
  keys: z.array(
    z.strictObject({
      id: z.string().min(1).max(64),
      pem: z.string().min(1),
    }),
  ),
  receipts: z.array(z.unknown()),
});
type BackupBundle = z.infer<typeof BackupBundle>;

export class ClinicBackupError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ClinicBackupError";
    this.code = code;
  }
}

export interface BackupReport {
  readonly file: string;
  readonly createdAtISO: string;
  readonly databaseBytes: number;
  readonly fhirDatabaseBytes: number;
  readonly fhirRecords: number;
  readonly receipts: number;
}

export interface RestoreReport {
  readonly file: string;
  readonly createdAtISO: string;
  readonly databaseBytes: number;
  readonly fhirDatabaseBytes: number;
  readonly fhirRecords: number;
  readonly receiptsVerified: number;
  readonly cases: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBundle(file: string): BackupBundle {
  if (!existsSync(file)) throw new ClinicBackupError("clinic_backup_missing", `backup file not found: ${file}`);
  let text: string;
  try {
    text = gunzipSync(readFileSync(file), { maxOutputLength: GZIP_LIMIT }).toString("utf8");
  } catch {
    throw new ClinicBackupError("clinic_backup_unreadable", "the backup is not a readable gzip archive");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ClinicBackupError("clinic_backup_unreadable", "the backup is not valid JSON");
  }
  if (isRecord(parsed) && parsed["format"] === "sancho-clinic-backup" && parsed["version"] !== BUNDLE_VERSION) {
    throw new ClinicBackupError(
      "clinic_backup_version_unsupported",
      "the backup predates the FHIR store; restore refused — take a fresh backup on this box",
    );
  }
  const result = BackupBundle.safeParse(parsed);
  if (!result.success) {
    throw new ClinicBackupError("clinic_backup_invalid", "the backup does not match the clinic backup format");
  }
  return result.data;
}

function accountKeys(bundle: BackupBundle): Map<string, string> {
  return new Map(bundle.accounts.clinicians.map((account) => [account.id, account.publicKeyPem]));
}

/**
 * A backup without a clinician's private key cannot restore a box that can
 * approve again. Every key must be present and must derive the stored public
 * key; a mismatch is a refusal, never a warning.
 */
function validateAccountKeys(bundle: BackupBundle): void {
  const byId = new Map(bundle.keys.map((entry) => [entry.id, entry.pem]));
  for (const account of bundle.accounts.clinicians) {
    const pem = byId.get(account.id);
    if (pem === undefined) {
      throw new ClinicBackupError(
        "clinic_backup_key_missing",
        `the backup has no signing key for "${account.id}"`,
      );
    }
    let derived: string;
    try {
      derived = String(createPublicKey(createPrivateKey(pem)).export({ type: "spki", format: "pem" }));
    } catch {
      throw new ClinicBackupError(
        "clinic_backup_key_invalid",
        `the backup signing key for "${account.id}" is not a usable private key`,
      );
    }
    if (derived !== account.publicKeyPem) {
      throw new ClinicBackupError(
        "clinic_backup_key_invalid",
        `the backup signing key for "${account.id}" does not match the account record`,
      );
    }
  }
}

function databaseBytes(bundle: BackupBundle): Buffer {
  return decodeDatabase(bundle.database, "database", "clinic_backup_database_tampered");
}

function fhirDatabaseBytes(bundle: BackupBundle): Buffer | null {
  return bundle.fhirDatabase === null
    ? null
    : decodeDatabase(bundle.fhirDatabase, "FHIR database", "clinic_backup_fhir_database_tampered");
}

function decodeDatabase(encoded: EncodedDatabase, label: string, tamperedCode: string): Buffer {
  let bytes: Buffer;
  try {
    bytes = Buffer.from(encoded.base64, "base64");
  } catch {
    throw new ClinicBackupError("clinic_backup_invalid", `the backup ${label} is not base64`);
  }
  if (bytes.length === 0) throw new ClinicBackupError("clinic_backup_invalid", `the backup ${label} is empty`);
  if (bytes.toString("base64") !== encoded.base64) {
    throw new ClinicBackupError("clinic_backup_invalid", `the backup ${label} is not valid base64`);
  }
  const digest = sha256Hex(bytes);
  if (digest !== encoded.sha256) {
    throw new ClinicBackupError(tamperedCode, `the backup ${label} does not match its SHA-256`);
  }
  return bytes;
}

/** Reads the snapshot with SQLite and refuses an archive whose DB is corrupt or no longer matches a receipt. */
function verifyDatabase(bytes: Buffer, bundle: BackupBundle): number {
  const directory = mkdtempSync(join(tmpdir(), "sancho-verify-"));
  const database = join(directory, "verify.db");
  writeFileSync(database, bytes, { mode: 0o600 });
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(database);
    const check = db.prepare("PRAGMA integrity_check").get();
    const verdict = check === undefined ? "invalid" : String(Object.values(check)[0] ?? "invalid");
    if (verdict !== "ok") {
      throw new ClinicBackupError("clinic_backup_database_corrupt", "the backup database failed its integrity check");
    }
    const cases = db.prepare("SELECT COUNT(*) AS count FROM cases").get();
    const count = Number(cases?.["count"] ?? 0);
    for (const receipt of bundle.receipts) {
      const parsed = receipt as ApprovalReceipt;
      const row = db
        .prepare("SELECT record_json FROM prescriptions WHERE case_id = ? AND id = ?")
        .get(parsed.payload.caseId, parsed.payload.prescriptionId);
      if (row === undefined) {
        throw new ClinicBackupError(
          "clinic_backup_receipt_unbacked",
          "a signed receipt names a prescription that is not in the backup",
        );
      }
      const json = row["record_json"];
      if (typeof json !== "string") {
        throw new ClinicBackupError("clinic_backup_database_corrupt", "a stored prescription is not text");
      }
      let prescription: unknown;
      try {
        prescription = JSON.parse(json);
      } catch {
        throw new ClinicBackupError("clinic_backup_database_corrupt", "a stored prescription is not valid JSON");
      }
      if (sha256Hex(canonicalJson(prescription)) !== parsed.payload.prescriptionSha256) {
        throw new ClinicBackupError(
          "clinic_backup_prescription_tampered",
          "a stored prescription does not match its signed receipt",
        );
      }
    }
    return count;
  } finally {
    db?.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function stamp(now: Date): string {
  return now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

/**
 * A consistent snapshot of an open SQLite file with SQLite's own VACUUM INTO,
 * so the live WAL is never copied byte for byte. Returns null when the file
 * does not exist yet.
 */
function snapshotDatabase(database: string): Buffer | null {
  if (!existsSync(database)) return null;
  const temporary = join(dirname(database), `.snapshot-${randomBytes(6).toString("hex")}.db`);
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(database);
    db.exec(`VACUUM INTO '${temporary.replaceAll("'", "''")}'`);
  } finally {
    db?.close();
  }
  try {
    return readFileSync(temporary);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

/** Reads the FHIR snapshot with SQLite and refuses an archive whose store is corrupt. */
function verifyFhirDatabase(bytes: Buffer): number {
  const directory = mkdtempSync(join(tmpdir(), "sancho-verify-fhir-"));
  const database = join(directory, "verify.db");
  writeFileSync(database, bytes, { mode: 0o600 });
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(database);
    const check = db.prepare("PRAGMA integrity_check").get();
    const verdict = check === undefined ? "invalid" : String(Object.values(check)[0] ?? "invalid");
    if (verdict !== "ok") {
      throw new ClinicBackupError(
        "clinic_backup_fhir_database_corrupt",
        "the backup FHIR database failed its integrity check",
      );
    }
    const records = db
      .prepare("SELECT COUNT(*) AS count FROM (SELECT DISTINCT resource_type, id FROM fhir_resources)")
      .get();
    return Number(records?.["count"] ?? 0);
  } finally {
    db?.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function backupName(now: Date): string {
  const time = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return `sancho-backup-${time}.json.gz`;
}

/** Takes a consistent snapshot with SQLite's own VACUUM INTO, then bundles it with the accounts and receipts. */
export function createBackup(options: {
  readonly clinicDir: string;
  readonly outFile?: string;
  readonly now?: () => number;
}): BackupReport {
  const database = join(options.clinicDir, "data", "sancho.db");
  const accountsFile = join(options.clinicDir, "accounts", "accounts.json");
  if (!existsSync(accountsFile)) {
    throw new ClinicBackupError("clinic_backup_no_accounts", "the box has no clinician accounts to back up");
  }
  const accounts = StoredAccounts.parse(JSON.parse(readFileSync(accountsFile, "utf8")));
  const keys = new Map(accounts.clinicians.map((account) => [account.id, account.publicKeyPem]));
  const privateKeys = accounts.clinicians.map((account) => {
    const path = join(options.clinicDir, "accounts", `${account.id}.key`);
    if (!existsSync(path)) {
      throw new ClinicBackupError(
        "clinic_backup_key_missing",
        `refusing to archive: clinician "${account.id}" has no signing key on this box`,
      );
    }
    const pem = readFileSync(path, "utf8");
    const derived = createPublicKey(createPrivateKey(pem)).export({ type: "spki", format: "pem" });
    if (derived !== account.publicKeyPem) {
      throw new ClinicBackupError(
        "clinic_backup_key_invalid",
        `refusing to archive: the signing key for "${account.id}" does not match the account record`,
      );
    }
    return { id: account.id, pem };
  });

  // Snapshot the case store and the FHIR store with SQLite's own VACUUM INTO, before anything is written.
  const bytes = snapshotDatabase(database);
  if (bytes === null) {
    throw new ClinicBackupError("clinic_backup_no_store", "the box has no case store yet; start the box once first");
  }
  // The FHIR store is snapshotted the same way, from its own file: a live WAL is never copied by hand.
  const fhirBytes = snapshotDatabase(join(options.clinicDir, "data", "fhir.db"));

  const receipts = readReceipts(join(options.clinicDir, "receipts"));
  for (const receipt of receipts) {
    const verdict = verifyReceipt(receipt, keys.get(receipt.kid));
    if (!verdict.ok) {
      throw new ClinicBackupError(
        "clinic_backup_receipt_invalid",
        `refusing to archive: receipt ${receipt.payload.prescriptionId} is invalid (${verdict.reason})`,
      );
    }
  }

  const now = new Date((options.now ?? Date.now)());
  const bundle: BackupBundle = {
    format: "sancho-clinic-backup",
    version: BUNDLE_VERSION,
    createdAtISO: now.toISOString(),
    database: { sha256: sha256Hex(bytes), base64: bytes.toString("base64") },
    fhirDatabase:
      fhirBytes === null ? null : { sha256: sha256Hex(fhirBytes), base64: fhirBytes.toString("base64") },
    accounts,
    keys: privateKeys,
    receipts,
  };
  // Fail before writing an archive that a restore would later refuse.
  verifyDatabase(bytes, bundle);
  const fhirRecords = fhirBytes === null ? 0 : verifyFhirDatabase(fhirBytes);
  const directory = options.outFile === undefined ? join(options.clinicDir, "backups") : undefined;
  if (directory !== undefined) mkdirSync(directory, { recursive: true, mode: 0o700 });
  let file = options.outFile ?? join(directory as string, backupName(now));
  if (options.outFile === undefined && existsSync(file)) {
    file = file.replace(/\.json\.gz$/, `-${randomBytes(3).toString("hex")}.json.gz`);
  }
  writeFileSync(file, gzipSync(Buffer.from(JSON.stringify(bundle), "utf8"), { level: 9 }), { mode: 0o600 });
  return {
    file,
    createdAtISO: bundle.createdAtISO,
    databaseBytes: bytes.length,
    fhirDatabaseBytes: fhirBytes?.length ?? 0,
    fhirRecords,
    receipts: receipts.length,
  };
}

/** Validates an archive without writing anything. This is the restore gate. */
export function verifyBackup(file: string): RestoreReport {
  const bundle = parseBundle(file);
  const bytes = databaseBytes(bundle);
  validateAccountKeys(bundle);
  const keys = accountKeys(bundle);
  let receiptsVerified = 0;
  for (const item of bundle.receipts) {
    const parsed = item as Partial<ApprovalReceipt>;
    const kid = typeof parsed.kid === "string" ? parsed.kid : "";
    const verdict = verifyReceipt(item, keys.get(kid));
    if (!verdict.ok) {
      throw new ClinicBackupError(
        "clinic_backup_receipt_invalid",
        `the backup holds an invalid receipt (${verdict.reason}); restore refused`,
      );
    }
    receiptsVerified += 1;
  }
  const cases = verifyDatabase(bytes, bundle);
  const fhirBytes = fhirDatabaseBytes(bundle);
  const fhirRecords = fhirBytes === null ? 0 : verifyFhirDatabase(fhirBytes);
  return {
    file,
    createdAtISO: bundle.createdAtISO,
    databaseBytes: bytes.length,
    fhirDatabaseBytes: fhirBytes?.length ?? 0,
    fhirRecords,
    receiptsVerified,
    cases,
  };
}

/**
 * Rewrites the box from an archive. Every receipt signature, the database hash
 * and every prescription binding are checked before the first file is replaced.
 */
export function restoreBackup(options: {
  readonly clinicDir: string;
  readonly file: string;
  readonly now?: () => number;
}): RestoreReport {
  const report = verifyBackup(options.file);
  const bundle = parseBundle(options.file);
  const bytes = databaseBytes(bundle);
  const fhirBytes = fhirDatabaseBytes(bundle);
  const now = new Date((options.now ?? Date.now)());
  const suffix = `.pre-restore-${stamp(now)}`;

  const dataDir = join(options.clinicDir, "data");
  const accountsDir = join(options.clinicDir, "accounts");
  const receiptsDir = join(options.clinicDir, "receipts");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(options.clinicDir, { recursive: true, mode: 0o700 });

  const database = join(dataDir, "sancho.db");
  const databaseTemporary = join(dataDir, `.restore-${randomBytes(6).toString("hex")}.db`);
  writeFileSync(databaseTemporary, bytes, { mode: 0o600 });

  const fhirDatabase = join(dataDir, "fhir.db");
  const fhirTemporary =
    fhirBytes === null ? null : join(dataDir, `.restore-fhir-${randomBytes(6).toString("hex")}.db`);
  if (fhirBytes !== null && fhirTemporary !== null) writeFileSync(fhirTemporary, fhirBytes, { mode: 0o600 });

  const accountsTemporary = join(options.clinicDir, `.accounts-${randomBytes(6).toString("hex")}.json`);
  writeFileSync(accountsTemporary, `${JSON.stringify(bundle.accounts, null, 2)}\n`, { mode: 0o600 });

  const receiptsTemporary = join(options.clinicDir, `.receipts-${randomBytes(6).toString("hex")}`);
  mkdirSync(receiptsTemporary, { mode: 0o700 });
  for (const item of bundle.receipts) {
    const receipt = item as ApprovalReceipt;
    writeFileSync(
      join(receiptsTemporary, `${receipt.payload.caseId}.${receipt.payload.prescriptionId}.json`),
      `${canonicalJson(receipt)}\n`,
      { mode: 0o600 },
    );
  }

  if (existsSync(database)) renameSync(database, `${database}${suffix}`);
  for (const sidecar of [`${database}-wal`, `${database}-shm`]) {
    if (existsSync(sidecar)) renameSync(sidecar, `${sidecar}${suffix}`);
  }
  renameSync(databaseTemporary, database);

  // The FHIR store is rewritten from the archive too. When the archive has none, the live file is moved aside
  // rather than left beside older cases: a restore must leave the box in exactly the archived state.
  if (existsSync(fhirDatabase)) renameSync(fhirDatabase, `${fhirDatabase}${suffix}`);
  for (const sidecar of [`${fhirDatabase}-wal`, `${fhirDatabase}-shm`]) {
    if (existsSync(sidecar)) renameSync(sidecar, `${sidecar}${suffix}`);
  }
  if (fhirTemporary !== null) renameSync(fhirTemporary, fhirDatabase);

  if (existsSync(accountsDir)) renameSync(accountsDir, `${accountsDir}${suffix}`);
  mkdirSync(accountsDir, { recursive: true, mode: 0o700 });
  renameSync(accountsTemporary, join(accountsDir, "accounts.json"));
  for (const key of bundle.keys) {
    writeFileSync(join(accountsDir, `${key.id}.key`), key.pem, { mode: 0o600 });
  }

  if (existsSync(receiptsDir)) renameSync(receiptsDir, `${receiptsDir}${suffix}`);
  renameSync(receiptsTemporary, receiptsDir);

  return report;
}

function readReceipts(directory: string): ApprovalReceipt[] {
  if (!existsSync(directory)) return [];
  const receipts: ApprovalReceipt[] = [];
  for (const name of readdirSync(directory).sort()) {
    if (!name.endsWith(".json")) continue;
    try {
      receipts.push(JSON.parse(readFileSync(join(directory, name), "utf8")) as ApprovalReceipt);
    } catch {
      throw new ClinicBackupError("clinic_receipt_unreadable", `clinic receipt ${name} is unreadable`);
    }
  }
  return receipts;
}
