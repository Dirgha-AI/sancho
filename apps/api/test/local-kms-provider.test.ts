import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveCmekHelper } from "../src/app.js";
import { CmekManager } from "../src/crypto/cmek-manager.js";
import { DevKmsKeyProvider } from "../src/crypto/dev-kms-provider.js";
import {
  LOCAL_KMS_KEY_FILE_ENV,
  LocalKmsKeyProvider,
  LocalKmsProviderError,
  kmsKeyFingerprint,
  resolveLocalKmsProvider,
} from "../src/crypto/local-kms-provider.js";
import { ApiError } from "../src/errors.js";

const MARKER = "synthetic-local-kms-marker-note";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sancho-local-kms-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function keyFile(name: string, bytes: Buffer = randomBytes(32), mode = 0o600): string {
  const path = join(dir, name);
  writeFileSync(path, bytes, { mode });
  chmodSync(path, mode);
  return path;
}

describe("LocalKmsKeyProvider key files", () => {
  it("refuses construction when no key-file env var is set (missing posture, var named)", () => {
    let error: unknown;
    try {
      LocalKmsKeyProvider.fromEnvironment({});
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(LocalKmsProviderError);
    expect((error as LocalKmsProviderError).posture).toBe("missing");
    expect((error as Error).message).toContain(LOCAL_KMS_KEY_FILE_ENV);
  });

  it("refuses a missing key file", () => {
    expect(() =>
      LocalKmsKeyProvider.fromEnvironment({ SANCHO_KMS_KEY_FILE: join(dir, "absent.key") }),
    ).toThrow(/could not be read/);
  });

  it("refuses a key file that is not exactly 32 bytes", () => {
    const short = keyFile("short.key", randomBytes(5));
    expect(() => LocalKmsKeyProvider.fromEnvironment({ SANCHO_KMS_KEY_FILE: short })).toThrow(
      /exactly 32 bytes \(found 5\)/,
    );
    const long = keyFile("long.key", randomBytes(33));
    expect(() => LocalKmsKeyProvider.fromEnvironment({ SANCHO_KMS_KEY_FILE: long })).toThrow(
      /exactly 32 bytes \(found 33\)/,
    );
  });

  it("refuses a key file wider than 0600", () => {
    const wide = keyFile("wide.key", randomBytes(32), 0o644);
    expect(() => LocalKmsKeyProvider.fromEnvironment({ SANCHO_KMS_KEY_FILE: wide })).toThrow(/must be 0600/);
  });

  it("accepts the legacy SANCHO_DEV_KMS_KEY_FILE spelling (ops-drill compat)", async () => {
    const file = keyFile("legacy.key");
    const provider = LocalKmsKeyProvider.fromEnvironment({ SANCHO_DEV_KMS_KEY_FILE: file });
    expect(provider.keyId).toMatch(/^[0-9a-f]{32}$/);
    await expect(provider.isKeyActive(provider.keyId)).resolves.toBe(true);
  });

  it("DevKmsKeyProvider is the same class under its historical name", () => {
    expect(DevKmsKeyProvider).toBe(LocalKmsKeyProvider);
  });

  it("fingerprints are public and stable, and never equal the key bytes", () => {
    const key = Buffer.alloc(32, 7);
    const provider = new LocalKmsKeyProvider(key);
    expect(provider.keyId).toBe(kmsKeyFingerprint(key));
    expect(provider.keyId).toHaveLength(32);
    expect(provider.keyId).not.toContain(key.toString("hex"));
  });

  it("refuses duplicate primary/retired key material at construction", () => {
    const key = randomBytes(32);
    expect(() => new LocalKmsKeyProvider(key, [Buffer.from(key)])).toThrow(/duplicates/);
    expect(() => new LocalKmsKeyProvider(randomBytes(31))).toThrow(/exactly 32 bytes/);
  });
});

describe("LocalKmsKeyProvider behind CmekManager", () => {
  it("round-trips an envelope and the marker never appears in it", async () => {
    const kms = new LocalKmsKeyProvider(randomBytes(32));
    const manager = new CmekManager(kms);
    const envelope = await manager.encrypt(kms.keyId, MARKER);
    expect(envelope.keyId).toBe(kms.keyId);
    expect(JSON.stringify(envelope)).not.toContain(MARKER);
    expect((await manager.decrypt(envelope)).toString("utf8")).toBe(MARKER);
  });

  it("retired keys decrypt but never encrypt (rotation)", async () => {
    const keyA = randomBytes(32);
    const keyB = randomBytes(32);
    const providerA = new LocalKmsKeyProvider(keyA);
    const managerA = new CmekManager(providerA);
    const envelopeA = await managerA.encrypt(providerA.keyId, MARKER);

    const rotated = new LocalKmsKeyProvider(keyB, [keyA]);
    const managerRotated = new CmekManager(rotated);
    expect(rotated.keyId).not.toBe(providerA.keyId);
    await expect(rotated.canDecryptDataKey(providerA.keyId)).resolves.toBe(true);
    await expect(rotated.isKeyActive(providerA.keyId)).resolves.toBe(false);
    expect((await managerRotated.decrypt(envelopeA)).toString("utf8")).toBe(MARKER);
    await expect(managerRotated.encrypt(providerA.keyId, MARKER)).rejects.toThrowError(ApiError);
    await expect(rotated.encryptDataKey(providerA.keyId, randomBytes(32))).rejects.toThrow(
      "unauthenticated",
    );

    const envelopeB = await managerRotated.encrypt(rotated.keyId, MARKER);
    expect(envelopeB.keyId).toBe(rotated.keyId);
  });

  it("wrong-key-only reads fail closed and leave the envelope unchanged", async () => {
    const providerA = new LocalKmsKeyProvider(randomBytes(32));
    const managerA = new CmekManager(providerA);
    const envelopeA = await managerA.encrypt(providerA.keyId, MARKER);
    const snapshot = JSON.stringify(envelopeA);

    const providerB = new LocalKmsKeyProvider(randomBytes(32));
    const managerB = new CmekManager(providerB);
    await expect(managerB.decrypt(envelopeA)).rejects.toThrow("tenant_access_denied");
    expect(JSON.stringify(envelopeA)).toBe(snapshot);
  });

  it("refuses tampered wrapped data keys and unknown key ids", async () => {
    const kms = new LocalKmsKeyProvider(randomBytes(32));
    const wrapped = await kms.encryptDataKey(kms.keyId, randomBytes(32));
    wrapped[wrapped.length - 1] = wrapped[wrapped.length - 1]! ^ 1;
    await expect(kms.decryptDataKey(kms.keyId, wrapped)).rejects.toThrow("tenant_access_denied");
    await expect(kms.decryptDataKey("no-such-key", randomBytes(60))).rejects.toThrow(
      "tenant_access_denied",
    );
    await expect(kms.encryptDataKey("no-such-key", randomBytes(32))).rejects.toThrow("unauthenticated");
  });

  it("env retired list accepts `:`-separated files", async () => {
    const fileA = keyFile("a.key");
    const fileB = keyFile("b.key");
    const provider = LocalKmsKeyProvider.fromEnvironment({
      SANCHO_KMS_KEY_FILE: fileB,
      SANCHO_KMS_RETIRED_KEY_FILES: fileA,
    });
    const fromA = LocalKmsKeyProvider.fromKeyFile(fileA);
    expect(provider.keyId).toBe(LocalKmsKeyProvider.fromKeyFile(fileB).keyId);
    expect(provider.retiredKeyIds).toEqual([fromA.keyId]);
  });

  it("resolveLocalKmsProvider defaults the key id and rejects a mismatched CMEK_KEY_ID", () => {
    const file = keyFile("primary.key");
    const env = { SANCHO_KMS_KEY_FILE: file };
    const resolved = resolveLocalKmsProvider(env, undefined);
    expect(resolved.keyId).toBe(resolved.provider.keyId);
    expect(resolveLocalKmsProvider(env, `  ${resolved.keyId} `).keyId).toBe(resolved.keyId);
    expect(() => resolveLocalKmsProvider(env, "some-other-key-id")).toThrow(LocalKmsProviderError);
    expect(() => resolveLocalKmsProvider(env, "some-other-key-id")).toThrow(/does not match/);
  });
});

describe("CmekManager AAD binding", () => {
  const aadFor = (org: string, caseId: string) => Buffer.from(JSON.stringify(["t", org, caseId]));

  it("decrypts only under the same additional authenticated data", async () => {
    const kms = new LocalKmsKeyProvider(randomBytes(32));
    const manager = new CmekManager(kms);
    const envelope = await manager.encrypt(kms.keyId, MARKER, {
      additionalAuthenticatedData: aadFor("org-a", "case-1"),
    });
    expect(
      (await manager.decrypt(envelope, { additionalAuthenticatedData: aadFor("org-a", "case-1") })).toString(),
    ).toBe(MARKER);
    // AAD mismatch (other case), other tenant, and missing AAD all refuse.
    await expect(
      manager.decrypt(envelope, { additionalAuthenticatedData: aadFor("org-a", "case-2") }),
    ).rejects.toThrowError(ApiError);
    await expect(
      manager.decrypt(envelope, { additionalAuthenticatedData: aadFor("org-b", "case-1") }),
    ).rejects.toThrowError(ApiError);
    await expect(manager.decrypt(envelope)).rejects.toThrowError(ApiError);
  });

  it("rotation keeps the AAD binding", async () => {
    const keyA = randomBytes(32);
    const keyB = randomBytes(32);
    const providerA = new LocalKmsKeyProvider(keyA);
    const managerA = new CmekManager(providerA);
    const providerB = new LocalKmsKeyProvider(keyB, [keyA]);
    const manager = new CmekManager(providerB);
    const aad = aadFor("org-a", "case-1");
    const envelope = await managerA.encrypt(providerA.keyId, MARKER, {
      additionalAuthenticatedData: aad,
    });
    const rotated = await manager.rotate(envelope, providerB.keyId, {
      additionalAuthenticatedData: aad,
    });
    expect(rotated.keyId).toBe(providerB.keyId);
    expect(
      (await manager.decrypt(rotated, { additionalAuthenticatedData: aad })).toString(),
    ).toBe(MARKER);
    await expect(
      manager.decrypt(rotated, { additionalAuthenticatedData: aadFor("org-a", "case-9") }),
    ).rejects.toThrowError(ApiError);
  });

  it("the app envelope helper passes AAD through", async () => {
    const kms = new LocalKmsKeyProvider(randomBytes(32));
    const helper = resolveCmekHelper({ kms, cmekKeyId: kms.keyId });
    const envelope = await helper!.encrypt(MARKER, {
      additionalAuthenticatedData: aadFor("org-a", "case-1"),
    });
    expect(
      (
        await helper!.decrypt(envelope, {
          additionalAuthenticatedData: aadFor("org-a", "case-1"),
        })
      ).toString(),
    ).toBe(MARKER);
    await expect(helper!.decrypt(envelope)).rejects.toThrowError(ApiError);
  });
});
