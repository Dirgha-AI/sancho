import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { CmekManager, type KmsKeyProvider } from "../src/crypto/cmek-manager.js";
import { ApiError } from "../src/errors.js";

class MockKmsProvider implements KmsKeyProvider {
  private readonly keys = new Map<string, { secret: Buffer; active: boolean }>();

  constructor() {
    this.keys.set("key-primary", { secret: randomBytes(32), active: true });
    this.keys.set("key-revoked", { secret: randomBytes(32), active: false });
    this.keys.set("key-secondary", { secret: randomBytes(32), active: true });
  }

  async encryptDataKey(keyId: string, plaintextKey: Buffer): Promise<Buffer> {
    const key = this.keys.get(keyId);
    if (!key || !key.active) throw new ApiError("unauthenticated");
    // XOR mock encryption for test determinism
    const encrypted = Buffer.alloc(plaintextKey.length);
    for (let i = 0; i < plaintextKey.length; i++) {
      encrypted[i] = plaintextKey[i]! ^ key.secret[i % key.secret.length]!;
    }
    return encrypted;
  }

  async decryptDataKey(keyId: string, encryptedKey: Buffer): Promise<Buffer> {
    const key = this.keys.get(keyId);
    if (!key || !key.active) throw new ApiError("tenant_access_denied");
    const decrypted = Buffer.alloc(encryptedKey.length);
    for (let i = 0; i < encryptedKey.length; i++) {
      decrypted[i] = encryptedKey[i]! ^ key.secret[i % key.secret.length]!;
    }
    return decrypted;
  }

  async isKeyActive(keyId: string): Promise<boolean> {
    return Boolean(this.keys.get(keyId)?.active);
  }

  revoke(keyId: string): void {
    const key = this.keys.get(keyId);
    if (key) key.active = false;
  }
}

describe("CmekManager", () => {
  it("encrypts and decrypts sensitive clinical payloads using envelope encryption", async () => {
    const kms = new MockKmsProvider();
    const manager = new CmekManager(kms);

    const secretClinicalNote = "Patient exhibits signs of moderate hypertension; prescribed Telmisartan 40mg.";
    const envelope = await manager.encrypt("key-primary", secretClinicalNote);

    expect(envelope.algorithm).toBe("AES-256-GCM");
    expect(envelope.ciphertext).toBeDefined();

    const decrypted = await manager.decrypt(envelope);
    expect(decrypted.toString("utf8")).toBe(secretClinicalNote);
  });

  it("fails decryption immediately when customer revokes KMS master key", async () => {
    const kms = new MockKmsProvider();
    const manager = new CmekManager(kms);

    const envelope = await manager.encrypt("key-primary", "Sensitive patient note");
    kms.revoke("key-primary");

    await expect(manager.decrypt(envelope)).rejects.toThrowError(ApiError);
  });

  it("rotates envelope encryption key smoothly to a new master key", async () => {
    const kms = new MockKmsProvider();
    const manager = new CmekManager(kms);

    const originalNote = "Patient allergy: Penicillin.";
    const originalEnvelope = await manager.encrypt("key-primary", originalNote);

    const rotated = await manager.rotate(originalEnvelope, "key-secondary");
    expect(rotated.keyId).toBe("key-secondary");

    const decrypted = await manager.decrypt(rotated);
    expect(decrypted.toString("utf8")).toBe(originalNote);
  });
});
