import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ApiError } from "../errors.js";

export interface KmsKeyProvider {
  encryptDataKey(keyId: string, plaintextKey: Buffer): Promise<Buffer>;
  decryptDataKey(keyId: string, encryptedKey: Buffer): Promise<Buffer>;
  isKeyActive(keyId: string): Promise<boolean>;
}

export interface CmekEnvelope {
  readonly keyId: string;
  readonly encryptedDataKey: string;
  readonly iv: string;
  readonly ciphertext: string;
  readonly tag: string;
  readonly algorithm: "AES-256-GCM";
}

export class CmekManager {
  constructor(private readonly kms: KmsKeyProvider) {}

  async encrypt(keyId: string, plaintext: Buffer | string): Promise<CmekEnvelope> {
    const active = await this.kms.isKeyActive(keyId);
    if (!active) {
      throw new ApiError("unauthenticated");
    }

    const raw = typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : plaintext;
    const dataKey = randomBytes(32);
    const iv = randomBytes(12);

    const cipher = createCipheriv("aes-256-gcm", dataKey, iv);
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

  async decrypt(envelope: CmekEnvelope): Promise<Buffer> {
    if (envelope.algorithm !== "AES-256-GCM") {
      throw new ApiError("invalid_request");
    }

    const active = await this.kms.isKeyActive(envelope.keyId);
    if (!active) {
      throw new ApiError("tenant_access_denied");
    }

    const encryptedDataKey = Buffer.from(envelope.encryptedDataKey, "base64url");
    const dataKey = await this.kms.decryptDataKey(envelope.keyId, encryptedDataKey);
    const iv = Buffer.from(envelope.iv, "base64url");
    const ciphertext = Buffer.from(envelope.ciphertext, "base64url");
    const tag = Buffer.from(envelope.tag, "base64url");

    try {
      const decipher = createDecipheriv("aes-256-gcm", dataKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new ApiError("invalid_request");
    }
  }

  async rotate(envelope: CmekEnvelope, newKeyId: string): Promise<CmekEnvelope> {
    const decrypted = await this.decrypt(envelope);
    return this.encrypt(newKeyId, decrypted);
  }
}
