import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createApp, getCmekHelper, resolveCaseStore, resolveCmekHelper } from "../src/app.js";
import { ConfigError } from "../src/config.js";
import { CmekManager, type KmsKeyProvider } from "../src/crypto/cmek-manager.js";
import { ApiError } from "../src/errors.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { PostgresRlsCaseStore, type PostgresPool } from "../src/store/postgres-rls-store.js";

const SECRET = "synthetic-jwt-secret-0123456789abcdef";

class MockKmsProvider implements KmsKeyProvider {
  private readonly keys = new Map<string, { secret: Buffer; active: boolean }>([
    ["key-primary", { secret: randomBytes(32), active: true }],
    ["key-secondary", { secret: randomBytes(32), active: true }],
  ]);

  private xor(data: Buffer, secret: Buffer): Buffer {
    const out = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i++) {
      out[i] = data[i]! ^ secret[i % secret.length]!;
    }
    return out;
  }

  async encryptDataKey(keyId: string, plaintextKey: Buffer): Promise<Buffer> {
    const key = this.keys.get(keyId);
    if (!key || !key.active) throw new ApiError("unauthenticated");
    return this.xor(plaintextKey, key.secret);
  }

  async decryptDataKey(keyId: string, encryptedKey: Buffer): Promise<Buffer> {
    const key = this.keys.get(keyId);
    if (!key || !key.active) throw new ApiError("tenant_access_denied");
    return this.xor(encryptedKey, key.secret);
  }

  async isKeyActive(keyId: string): Promise<boolean> {
    return Boolean(this.keys.get(keyId)?.active);
  }

  revoke(keyId: string): void {
    const key = this.keys.get(keyId);
    if (key) key.active = false;
  }
}

describe("enterprise wiring resolvers", () => {
  it("wires the CMEK helper round-trip and rotation through the configured KMS key", async () => {
    const kms = new MockKmsProvider();
    const helper = resolveCmekHelper({ kms, cmekKeyId: "key-primary" });
    expect(helper?.keyId).toBe("key-primary");

    const envelope = await helper!.encrypt("synthetic clinical note");
    expect(envelope.keyId).toBe("key-primary");
    expect((await helper!.decrypt(envelope)).toString("utf8")).toBe("synthetic clinical note");

    const rotated = await helper!.rotate(envelope, "key-secondary");
    expect(rotated.keyId).toBe("key-secondary");
    expect((await helper!.decrypt(rotated)).toString("utf8")).toBe("synthetic clinical note");
  });

  it("fails closed through the wired CMEK helper when the KMS key is revoked", async () => {
    const kms = new MockKmsProvider();
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET },
      { store: new MemoryCaseStore(), kms, cmekKeyId: "key-primary" },
    );
    const helper = getCmekHelper(app);
    expect(helper).toBeDefined();

    const envelope = await helper!.encrypt("synthetic clinical note");
    kms.revoke("key-primary");

    await expect(helper!.decrypt(envelope)).rejects.toThrow("tenant_access_denied");
    await expect(helper!.encrypt("another note")).rejects.toThrow("unauthenticated");
    await expect(helper!.rotate(envelope, "key-secondary")).rejects.toThrow("tenant_access_denied");

    const plainApp = createApp({ demoMode: false, jwtSecret: SECRET }, { store: new MemoryCaseStore() });
    expect(getCmekHelper(plainApp)).toBeUndefined();
  });

  it("rejects ambiguous or incomplete CMEK and store wiring at startup", () => {
    const kms = new MockKmsProvider();
    expect(() => resolveCmekHelper({ cmek: new CmekManager(kms), kms, cmekKeyId: "key-primary" })).toThrow(
      ConfigError,
    );
    expect(() => resolveCmekHelper({ kms })).toThrow(/CMEK_KEY_ID/);
    expect(() => resolveCmekHelper({ kms, cmekKeyId: "  " })).toThrow(/CMEK_KEY_ID/);
    expect(() => resolveCmekHelper({ cmekKeyId: "key-primary" })).toThrow(/CMEK_KEY_ID/);
    expect(resolveCmekHelper({})).toBeUndefined();
    expect(() => createApp({ demoMode: false, jwtSecret: SECRET }, { kms })).toThrow(ConfigError);
  });

  it("selects the Postgres RLS store only from an explicitly supplied pool", () => {
    const pool = {
      connect: async () => {
        throw new Error("pool not used in this test");
      },
      query: async () => {
        throw new Error("pool not used in this test");
      },
    } as unknown as PostgresPool;

    expect(resolveCaseStore({ postgresPool: pool })).toBeInstanceOf(PostgresRlsCaseStore);
    expect(resolveCaseStore({})).toBeInstanceOf(MemoryCaseStore);
    expect(() => resolveCaseStore({ store: new MemoryCaseStore(), postgresPool: pool })).toThrow(ConfigError);
  });
});
