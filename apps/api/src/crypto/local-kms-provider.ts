import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { delimiter } from "node:path";
import { ApiError } from "../errors.js";
import type { KmsKeyProvider } from "./cmek-manager.js";

/**
 * Local (sovereign) KMS provider: a key-file master key behind the
 * `KmsKeyProvider` interface `CmekManager` already consumes (X16).
 *
 * The primary key file holds exactly 32 raw bytes with mode 0600
 * (`openssl rand 32 > kms.key && chmod 600 kms.key`). Data keys are
 * wrapped with AES-256-GCM under the master key; the wrapped form is
 * `iv(12) || tag(16) || ciphertext` with the key fingerprint as
 * additional authenticated data, so a wrapped key cannot be replayed
 * under a different key id.
 *
 * Key ids are public fingerprints — the first 32 hex chars of the
 * SHA-256 of the key bytes — never key material. Retired key files
 * (decrypt-only, for rotation) are listed in
 * `SANCHO_KMS_RETIRED_KEY_FILES` (`:`-separated paths): envelopes under
 * a retired key still unwrap, new wraps under it are refused.
 *
 * Managed-cloud KMS providers stay documented seams for embedders:
 * implement `KmsKeyProvider` (plus optional `canDecryptDataKey` for
 * rotation) and pass it via `AppDeps.kms` / `AppDeps.cmek`. This local
 * provider exists so `SANCHO_CMEK_ENABLED=true` boots the standalone
 * sovereign server with no external service.
 *
 * Error messages name env vars and byte counts/modes only — never key
 * bytes, file contents, or paths' values beyond the variable name.
 */

export const LOCAL_KMS_KEY_FILE_ENV = "SANCHO_KMS_KEY_FILE" as const;
export const LOCAL_KMS_RETIRED_KEY_FILES_ENV = "SANCHO_KMS_RETIRED_KEY_FILES" as const;
/** Legacy ops-drill spellings (scripts/ops/*), accepted as fallbacks. */
export const DEV_KMS_KEY_FILE_ENV = "SANCHO_DEV_KMS_KEY_FILE" as const;
export const DEV_KMS_RETIRED_KEY_FILES_ENV = "SANCHO_DEV_KMS_RETIRED_KEY_FILES" as const;

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class LocalKmsProviderError extends Error {
  /**
   * Startup posture, for the `boot_refused` reason mapping in server.ts:
   * "missing" when no key-file env var is set at all, "invalid" for every
   * way a configured key file can be unusable.
   */
  readonly posture: "missing" | "invalid";

  constructor(message: string, posture: "missing" | "invalid") {
    super(message);
    this.name = "LocalKmsProviderError";
    this.posture = posture;
  }
}

/** Public fingerprint of a master key: truncated SHA-256 hex (never the key). */
export function kmsKeyFingerprint(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

function wrapAad(keyId: string): Buffer {
  return Buffer.from(`sancho-kms-wrap-v1:${keyId}`, "utf8");
}

function readKeyFile(path: string, envName: string): Buffer {
  let mode: number;
  let isFile: boolean;
  try {
    const stat = statSync(path);
    mode = stat.mode;
    isFile = stat.isFile();
  } catch {
    throw new LocalKmsProviderError(`${envName} key file could not be read`, "invalid");
  }
  if (!isFile) {
    throw new LocalKmsProviderError(`${envName} key file could not be read`, "invalid");
  }
  if ((mode & 0o077) !== 0) {
    throw new LocalKmsProviderError(
      `${envName} key file must be 0600 (found 0${(mode & 0o777).toString(8)})`,
      "invalid",
    );
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    throw new LocalKmsProviderError(`${envName} key file could not be read`, "invalid");
  }
  if (bytes.length !== KEY_BYTES) {
    throw new LocalKmsProviderError(
      `${envName} key file must contain exactly ${KEY_BYTES} bytes (found ${bytes.length})`,
      "invalid",
    );
  }
  return bytes;
}

function splitKeyFileList(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  return raw
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function nonBlank(env: Readonly<Record<string, string | undefined>>, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim() ?? "";
    if (value.length > 0) return value;
  }
  return undefined;
}

export class LocalKmsKeyProvider implements KmsKeyProvider {
  /** Fingerprint of the primary (encrypt-capable) key — the `CMEK_KEY_ID` value. */
  readonly keyId: string;
  /** Fingerprints of retired (decrypt-only) keys, in configured order. */
  readonly retiredKeyIds: readonly string[];

  private readonly primaryKey: Buffer;
  private readonly keysByFingerprint: ReadonlyMap<string, Buffer>;

  constructor(primaryKey: Buffer, retiredKeys: readonly Buffer[] = []) {
    for (const [label, key] of [["primary", primaryKey], ...retiredKeys.map((k, i) => [`retired[${i}]`, k] as const)]) {
      if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
        throw new LocalKmsProviderError(
          `local KMS ${label} key must be exactly ${KEY_BYTES} bytes`,
          "invalid",
        );
      }
    }
    const byFingerprint = new Map<string, Buffer>();
    const primary = Buffer.from(primaryKey);
    const primaryId = kmsKeyFingerprint(primary);
    byFingerprint.set(primaryId, primary);
    const retiredIds: string[] = [];
    for (const retired of retiredKeys) {
      const copy = Buffer.from(retired);
      const id = kmsKeyFingerprint(copy);
      if (byFingerprint.has(id)) {
        throw new LocalKmsProviderError(
          "local KMS retired key duplicates the primary or another retired key",
          "invalid",
        );
      }
      byFingerprint.set(id, copy);
      retiredIds.push(id);
    }
    this.primaryKey = primary;
    this.keyId = primaryId;
    this.retiredKeyIds = Object.freeze(retiredIds);
    this.keysByFingerprint = byFingerprint;
  }

  static fromKeyFile(path: string, retiredKeyFiles: readonly string[] = []): LocalKmsKeyProvider {
    const primary = readKeyFile(path, LOCAL_KMS_KEY_FILE_ENV);
    const retired = retiredKeyFiles.map((file) => readKeyFile(file, LOCAL_KMS_RETIRED_KEY_FILES_ENV));
    return new LocalKmsKeyProvider(primary, retired);
  }

  static fromEnvironment(
    env: Readonly<Record<string, string | undefined>> = process.env,
  ): LocalKmsKeyProvider {
    const keyFile = nonBlank(env, [LOCAL_KMS_KEY_FILE_ENV, DEV_KMS_KEY_FILE_ENV]);
    if (keyFile === undefined) {
      throw new LocalKmsProviderError(
        `${LOCAL_KMS_KEY_FILE_ENV} (or ${DEV_KMS_KEY_FILE_ENV}) is required for the local KMS provider`,
        "missing",
      );
    }
    const retiredRaw = nonBlank(env, [LOCAL_KMS_RETIRED_KEY_FILES_ENV, DEV_KMS_RETIRED_KEY_FILES_ENV]);
    const retiredFiles = splitKeyFileList(retiredRaw);
    const primary = readKeyFile(keyFile, LOCAL_KMS_KEY_FILE_ENV);
    const retired = retiredFiles.map((file) => readKeyFile(file, LOCAL_KMS_RETIRED_KEY_FILES_ENV));
    return new LocalKmsKeyProvider(primary, retired);
  }

  async encryptDataKey(keyId: string, plaintextKey: Buffer): Promise<Buffer> {
    if (keyId !== this.keyId || !Buffer.isBuffer(plaintextKey) || plaintextKey.length === 0) {
      // Retired and unknown keys refuse new wraps, exactly like the
      // manager-level inactive-key refusal (fail closed, no fallback).
      throw new ApiError("unauthenticated");
    }
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.primaryKey, iv);
    cipher.setAAD(wrapAad(keyId));
    const ciphertext = Buffer.concat([cipher.update(plaintextKey), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  }

  async decryptDataKey(keyId: string, encryptedKey: Buffer): Promise<Buffer> {
    const key = this.keysByFingerprint.get(keyId);
    if (key === undefined || !Buffer.isBuffer(encryptedKey) || encryptedKey.length <= IV_BYTES + TAG_BYTES) {
      throw new ApiError("tenant_access_denied");
    }
    const iv = encryptedKey.subarray(0, IV_BYTES);
    const tag = encryptedKey.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const ciphertext = encryptedKey.subarray(IV_BYTES + TAG_BYTES);
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(wrapAad(keyId));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new ApiError("tenant_access_denied");
    }
  }

  async isKeyActive(keyId: string): Promise<boolean> {
    return keyId === this.keyId;
  }

  async canDecryptDataKey(keyId: string): Promise<boolean> {
    return this.keysByFingerprint.has(keyId);
  }
}

export interface ResolvedLocalKms {
  readonly provider: LocalKmsKeyProvider;
  /** The key id new envelopes must name: the explicit `CMEK_KEY_ID`, else the primary fingerprint. */
  readonly keyId: string;
}

/**
 * Server-boot resolution (unit-testable without `server.ts`): build the
 * local provider from the environment and resolve the active key id.
 * A non-blank explicit key id must name the primary key — anything else
 * (unknown or retired) would make every new wrap refuse at request time,
 * so it is refused here instead. Values are never echoed in errors.
 */
export function resolveLocalKmsProvider(
  env: Readonly<Record<string, string | undefined>>,
  explicitKeyId?: string,
): ResolvedLocalKms {
  const provider = LocalKmsKeyProvider.fromEnvironment(env);
  const wanted = explicitKeyId?.trim() ?? "";
  if (wanted.length > 0 && wanted !== provider.keyId) {
    throw new LocalKmsProviderError(
      "CMEK_KEY_ID does not match the local KMS primary key fingerprint",
      "invalid",
    );
  }
  return { provider, keyId: wanted.length > 0 ? wanted : provider.keyId };
}
