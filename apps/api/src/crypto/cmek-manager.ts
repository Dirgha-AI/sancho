import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ApiError } from "../errors.js";

export interface KmsKeyProvider {
  encryptDataKey(keyId: string, plaintextKey: Buffer): Promise<Buffer>;
  decryptDataKey(keyId: string, encryptedKey: Buffer): Promise<Buffer>;
  isKeyActive(keyId: string): Promise<boolean>;
  /**
   * Optional decrypt-only capability (X16 key rotation): a retired key is
   * not active for new encryption, but envelopes already wrapped under it
   * must still unwrap. Providers without this method keep the historical
   * behaviour — inactive means decrypt is refused too.
   */
  canDecryptDataKey?(keyId: string): Promise<boolean>;
}

/**
 * Optional authenticated-data binding for one envelope operation (X16).
 * When supplied, the payload cipher is bound to these bytes: decrypting
 * with different (or no) additional authenticated data fails closed.
 * Callers derive it from authenticated context (e.g. tenant + case in
 * `phi-codec.ts`); it is never a secret and never stored in the envelope.
 */
export interface CmekAadOptions {
  readonly additionalAuthenticatedData?: Buffer | string;
}

export interface CmekEnvelope {
  readonly keyId: string;
  readonly encryptedDataKey: string;
  readonly iv: string;
  readonly ciphertext: string;
  readonly tag: string;
  readonly algorithm: "AES-256-GCM";
}

/**
 * KMS refusal kinds surfaced to the audit sink (E5 PR3, design §1.6): an
 * inactive key refuses encrypt (`kms_key_unavailable`) and decrypt of a
 * revoked key (`kms_key_revoked`). The callback receives only the kind enum —
 * never the key id, which is a string and stays out of audit rows.
 */
export type KmsRefusalKind = "encrypt_denied" | "decrypt_denied";

export type KmsRefusalSink = (kind: KmsRefusalKind) => void | Promise<void>;

function toBuffer(value: Buffer | string): Buffer {
  return typeof value === "string" ? Buffer.from(value, "utf8") : value;
}

export class CmekManager {
  constructor(
    private readonly kms: KmsKeyProvider,
    private readonly onRefusal?: KmsRefusalSink,
  ) {}

  /** Fail-open audit hook: a throwing sink never changes the refusal below. */
  private async reportRefusal(kind: KmsRefusalKind): Promise<void> {
    try {
      await this.onRefusal?.(kind);
    } catch {
      // The encryption/decryption refusal is the security decision.
    }
  }

  async encrypt(
    keyId: string,
    plaintext: Buffer | string,
    options?: CmekAadOptions,
  ): Promise<CmekEnvelope> {
    const active = await this.kms.isKeyActive(keyId);
    if (!active) {
      await this.reportRefusal("encrypt_denied");
      throw new ApiError("unauthenticated");
    }

    const raw = typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : plaintext;
    const dataKey = randomBytes(32);
    const iv = randomBytes(12);

    const cipher = createCipheriv("aes-256-gcm", dataKey, iv);
    if (options?.additionalAuthenticatedData !== undefined) {
      cipher.setAAD(toBuffer(options.additionalAuthenticatedData));
    }
    const ciphertext = Buffer.concat([cipher.update(raw), cipher.final()]);
    const tag = cipher.getAuthTag();

    const encryptedDataKey = await this.kms.encryptDataKey(keyId, dataKey);

    return {
      keyId,
      encryptedDataKey: encryptedDataKey.toString("base64url"),
      iv: iv.toString("base64url"),
      ciphertext: ciphertext.toString("base64url"),
      tag: tag.toString("base64url"),
      algorithm: "AES-256-GCM",
    };
  }

  async decrypt(envelope: CmekEnvelope, options?: CmekAadOptions): Promise<Buffer> {
    if (envelope.algorithm !== "AES-256-GCM") {
      throw new ApiError("invalid_request");
    }

    // Active keys decrypt; retired keys may still decrypt when the provider
    // says so (`canDecryptDataKey`, X16 rotation). Anything else — revoked
    // or unknown — is refused before any key material is touched.
    const active = await this.kms.isKeyActive(envelope.keyId);
    const decryptCapable =
      active || (this.kms.canDecryptDataKey !== undefined
        ? await this.kms.canDecryptDataKey(envelope.keyId)
        : false);
    if (!decryptCapable) {
      await this.reportRefusal("decrypt_denied");
      throw new ApiError("tenant_access_denied");
    }

    const encryptedDataKey = Buffer.from(envelope.encryptedDataKey, "base64url");
    const dataKey = await this.kms.decryptDataKey(envelope.keyId, encryptedDataKey);
    const iv = Buffer.from(envelope.iv, "base64url");
    const ciphertext = Buffer.from(envelope.ciphertext, "base64url");
    const tag = Buffer.from(envelope.tag, "base64url");

    try {
      const decipher = createDecipheriv("aes-256-gcm", dataKey, iv);
      if (options?.additionalAuthenticatedData !== undefined) {
        decipher.setAAD(toBuffer(options.additionalAuthenticatedData));
      }
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new ApiError("invalid_request");
    }
  }

  async rotate(
    envelope: CmekEnvelope,
    newKeyId: string,
    options?: CmekAadOptions,
  ): Promise<CmekEnvelope> {
    const decrypted = await this.decrypt(envelope, options);
    return this.encrypt(newKeyId, decrypted, options);
  }
}
