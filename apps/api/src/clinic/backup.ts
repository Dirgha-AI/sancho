import {
  constants,
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  scryptSync,
} from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  chmodSync,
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
/**
 * F1 (red-team): the v2 payload is never written or accepted in plaintext.
 * Files are v3 encrypted envelopes around the gzipped v2 payload:
 * AES-256-GCM under a fresh data key, data key wrapped by scrypt(passphrase)
 * (primary, env CLINIC_BACKUP_PASSPHRASE) or RSA-OAEP-SHA256 to a recipient
 * public key (env CLINIC_BACKUP_RECIPIENT_PEM). Passphrase wins when both
 * are set. Signing-key PEMs exist only inside the encrypted payload.
 */
const ENVELOPE_VERSION = 3;
const ENVELOPE_AAD = Buffer.from("sancho-clinic-backup:v3", "utf8");
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;

export interface BackupKeyOptions {
  readonly passphrase?: string;
  readonly recipientPublicPem?: string;
  readonly recipientPrivatePem?: string;
}

interface BackupEnvelope {
  readonly format: "sancho-clinic-backup";
  readonly version: typeof ENVELOPE_VERSION;
  readonly encryption: {
    readonly algorithm: "AES-256-GCM";
    readonly kdf: "scrypt" | "rsa-oaep-sha256";
    readonly salt?: string;
    readonly wrappedKey: string;
    readonly wrapIv?: string;
    readonly wrapTag?: string;
    readonly dataIv: string;
    readonly dataTag: string;
    readonly ciphertext: string;
  };
}

function nonBlank(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value : undefined;
}

function backupKeysFromEnv(env: Readonly<Record<string, string | undefined>>): BackupKeyOptions {
  return {
    passphrase: nonBlank(env.CLINIC_BACKUP_PASSPHRASE),
    recipientPublicPem: nonBlank(env.CLINIC_BACKUP_RECIPIENT_PEM),
    recipientPrivatePem: nonBlank(env.CLINIC_BACKUP_RECIPIENT_PRIVATE_PEM),
  };
}

function aesGcmEncrypt(key: Buffer, plaintext: Buffer): { iv: Buffer; tag: Buffer; ciphertext: Buffer } {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(ENVELOPE_AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), ciphertext };
}

function aesGcmDecrypt(key: Buffer, iv: Buffer, tag: Buffer, ciphertext: Buffer): Buffer {
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(ENVELOPE_AAD);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** Seals a gzipped payload into a v3 envelope. Throws when no key is configured — there is no plaintext mode. */
export function sealBackupPayload(gzippedPayload: Buffer, options: BackupKeyOptions = {}): Buffer {
  const fromEnv = backupKeysFromEnv(process.env);
  const passphrase = nonBlank(options.passphrase) ?? fromEnv.passphrase;
  const recipientPublicPem = nonBlank(options.recipientPublicPem) ?? fromEnv.recipientPublicPem;
  const dataKey = randomBytes(32);
  const data = aesGcmEncrypt(dataKey, gzippedPayload);
  let envelope: BackupEnvelope;
  if (passphrase !== undefined) {
    const salt = randomBytes(16);
    const kek = scryptSync(passphrase, salt, 32, SCRYPT_PARAMS) as Buffer;
    const wrapped = aesGcmEncrypt(kek, dataKey);
    envelope = {
      format: "sancho-clinic-backup",
      version: ENVELOPE_VERSION,
      encryption: {
        algorithm: "AES-256-GCM",
        kdf: "scrypt",
        salt: salt.toString("base64"),
        wrappedKey: wrapped.ciphertext.toString("base64"),
        wrapIv: wrapped.iv.toString("base64"),
        wrapTag: wrapped.tag.toString("base64"),
        dataIv: data.iv.toString("base64"),
        dataTag: data.tag.toString("base64"),
        ciphertext: data.ciphertext.toString("base64"),
      },
    };
  } else if (recipientPublicPem !== undefined) {
    let wrappedKey: Buffer;
    try {
      wrappedKey = publicEncrypt(
        { key: recipientPublicPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
        dataKey,
      );
    } catch {
      throw new ClinicBackupError(
        "clinic_backup_key_invalid",
        "CLINIC_BACKUP_RECIPIENT_PEM is not a usable RSA public key; refusing to create clinic backup",
      );
    }
    envelope = {
      format: "sancho-clinic-backup",
      version: ENVELOPE_VERSION,
      encryption: {
        algorithm: "AES-256-GCM",
        kdf: "rsa-oaep-sha256",
        wrappedKey: wrappedKey.toString("base64"),
        dataIv: data.iv.toString("base64"),
        dataTag: data.tag.toString("base64"),
        ciphertext: data.ciphertext.toString("base64"),
      },
    };
  } else {
    throw new ClinicBackupError(
      "clinic_backup_key_required",
      "clinic backup encryption key required: set CLINIC_BACKUP_PASSPHRASE (preferred) or CLINIC_BACKUP_RECIPIENT_PEM; plaintext bundles are refused",
    );
  }
  return Buffer.from(JSON.stringify(envelope), "utf8");
}

function unwrapBackupDataKey(envelope: BackupEnvelope, options: BackupKeyOptions): Buffer {
  const fromEnv = backupKeysFromEnv(process.env);
  const enc = envelope.encryption;
  try {
    if (enc.kdf === "scrypt") {
      const passphrase = nonBlank(options.passphrase) ?? fromEnv.passphrase;
      if (passphrase === undefined || enc.salt === undefined || enc.wrapIv === undefined || enc.wrapTag === undefined) {
        throw new ClinicBackupError(
          "clinic_backup_key_required",
          "clinic backup passphrase required (CLINIC_BACKUP_PASSPHRASE) to restore this bundle",
        );
      }
      const kek = scryptSync(passphrase, Buffer.from(enc.salt, "base64"), 32, SCRYPT_PARAMS) as Buffer;
      return aesGcmDecrypt(kek, Buffer.from(enc.wrapIv, "base64"), Buffer.from(enc.wrapTag, "base64"), Buffer.from(enc.wrappedKey, "base64"));
    }
    if (enc.kdf === "rsa-oaep-sha256") {
      const privatePem = nonBlank(options.recipientPrivatePem) ?? fromEnv.recipientPrivatePem;
      if (privatePem === undefined) {
        throw new ClinicBackupError(
          "clinic_backup_key_required",
          "clinic backup recipient private key required to restore this bundle",
        );
      }
      return privateDecrypt(
        { key: privatePem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
        Buffer.from(enc.wrappedKey, "base64"),
      );
    }
    throw new ClinicBackupError("clinic_backup_version_unsupported", `unsupported clinic backup kdf ${String(enc.kdf)}; refusing to restore`);
  } catch (error) {
    if (error instanceof ClinicBackupError) throw error;
    throw new ClinicBackupError(
      "clinic_backup_decrypt_failed",
      "clinic backup decryption failed (wrong passphrase/key or tampered bundle); refusing to restore",
    );
  }
}

/** Opens a v3 envelope back to the gzipped payload bytes. */
export function openBackupPayload(bytes: Buffer, options: BackupKeyOptions = {}): Buffer {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ClinicBackupError("clinic_backup_unreadable", "the backup is not an encrypted v3 envelope; refusing to restore");
  }
  if (!isRecord(parsed) || parsed.format !== "sancho-clinic-backup" || parsed.version !== ENVELOPE_VERSION || !isRecord(parsed.encryption)) {
    throw new ClinicBackupError("clinic_backup_unreadable", "the backup is not an encrypted v3 envelope; refusing to restore");
  }
  const envelope = parsed as unknown as BackupEnvelope;
  const enc = envelope.encryption;
  if (
    enc.algorithm !== "AES-256-GCM" ||
    typeof enc.wrappedKey !== "string" ||
    typeof enc.dataIv !== "string" ||
    typeof enc.dataTag !== "string" ||
    typeof enc.ciphertext !== "string"
  ) {
    throw new ClinicBackupError("clinic_backup_invalid", "clinic backup v3 envelope is malformed; refusing to restore");
  }
  const dataKey = unwrapBackupDataKey(envelope, options);
  try {
    return aesGcmDecrypt(dataKey, Buffer.from(enc.dataIv, "base64"), Buffer.from(enc.dataTag, "base64"), Buffer.from(enc.ciphertext, "base64"));
  } catch {
    throw new ClinicBackupError(
      "clinic_backup_decrypt_failed",
      "clinic backup decryption failed (wrong passphrase/key or tampered bundle); refusing to restore",
    );
  }
}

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

function parseBundle(file: string, options: BackupKeyOptions = {}): BackupBundle {
  if (!existsSync(file)) throw new ClinicBackupError("clinic_backup_missing", `backup file not found: ${file}`);
  const raw = readFileSync(file);
  let parsed: unknown;
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    // Legacy gzip plaintext bundle. v2 is readable PHI/keys (F1): refused.
    // v1 keeps the pre-existing unsupported-version refusal.
    let inner: unknown;
    try {
      inner = JSON.parse(gunzipSync(raw, { maxOutputLength: GZIP_LIMIT }).toString("utf8"));
    } catch {
      throw new ClinicBackupError("clinic_backup_unreadable", "the backup is not a readable gzip archive");
    }
    if (isRecord(inner) && inner["format"] === "sancho-clinic-backup" && inner["version"] === BUNDLE_VERSION) {
      throw new ClinicBackupError(
        "clinic_backup_encryption_required",
        "refusing plaintext v2 clinic backup bundle (F1): v2 gzip bundles are readable plaintext PHI/keys and are no longer restorable; " +
          "migration: re-create an encrypted v3 bundle from the source clinic box with CLINIC_BACKUP_PASSPHRASE set, transfer it at mode 0600, and destroy the v2 file",
      );
    }
    parsed = inner;
  } else {
    let envelopePresent = false;
    try {
      const candidate: unknown = JSON.parse(raw.toString("utf8"));
      envelopePresent = isRecord(candidate) && candidate["format"] === "sancho-clinic-backup" && candidate["version"] === ENVELOPE_VERSION;
    } catch {
      envelopePresent = false;
    }
    if (envelopePresent) {
      const gzipped = openBackupPayload(raw, options);
      try {
        parsed = JSON.parse(gunzipSync(gzipped, { maxOutputLength: GZIP_LIMIT }).toString("utf8"));
      } catch {
        throw new ClinicBackupError("clinic_backup_unreadable", "the decrypted backup payload is not valid JSON");
      }
    } else {
      // Unencrypted JSON (or garbage): classify like the legacy path.
      try {
        parsed = JSON.parse(raw.toString("utf8"));
      } catch {
        throw new ClinicBackupError("clinic_backup_unreadable", "the backup is not valid JSON");
      }
      if (isRecord(parsed) && parsed["format"] === "sancho-clinic-backup" && parsed["version"] === BUNDLE_VERSION) {
        throw new ClinicBackupError(
          "clinic_backup_encryption_required",
          "refusing plaintext v2 clinic backup bundle (F1): v2 bundles are readable plaintext PHI/keys and are no longer restorable; " +
            "migration: re-create an encrypted v3 bundle from the source clinic box with CLINIC_BACKUP_PASSPHRASE set, transfer it at mode 0600, and destroy the v2 file",
        );
      }
    }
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
  readonly passphrase?: string;
  readonly recipientPublicPem?: string;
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
  const sealed = sealBackupPayload(
    gzipSync(Buffer.from(JSON.stringify(bundle), "utf8"), { level: 9 }),
    { passphrase: options.passphrase, recipientPublicPem: options.recipientPublicPem },
  );
  writeFileSync(file, sealed, { mode: 0o600 });
  chmodSync(file, 0o600);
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
export function verifyBackup(file: string, options: BackupKeyOptions = {}): RestoreReport {
  const bundle = parseBundle(file, options);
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
  readonly passphrase?: string;
  readonly recipientPrivatePem?: string;
}): RestoreReport {
  const keyOptions: BackupKeyOptions = {
    passphrase: options.passphrase,
    recipientPrivatePem: options.recipientPrivatePem,
  };
  const report = verifyBackup(options.file, keyOptions);
  const bundle = parseBundle(options.file, keyOptions);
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
