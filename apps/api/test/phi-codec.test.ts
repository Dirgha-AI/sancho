import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CmekManager } from "../src/crypto/cmek-manager.js";
import { LocalKmsKeyProvider } from "../src/crypto/local-kms-provider.js";
import { PhiCodec, phiAadFor } from "../src/crypto/phi-codec.js";
import { ApiError } from "../src/errors.js";

const MARKER = "synthetic-phi-marker-transcript";
const CTX_A = { organizationId: "org-a", caseId: "case-1" };

function codecWith(primary: Buffer, retired: readonly Buffer[] = []): {
  codec: PhiCodec;
  provider: LocalKmsKeyProvider;
} {
  const provider = new LocalKmsKeyProvider(primary, retired);
  return { codec: new PhiCodec(new CmekManager(provider), provider.keyId), provider };
}

describe("PhiCodec tenant+case AAD binding (X16)", () => {
  it("round-trips a value and the stored form carries no clinical marker", async () => {
    const { codec } = codecWith(randomBytes(32));
    const value = { transcriptEnglish: MARKER, facts: [] };
    const stored = await codec.encrypt(value, CTX_A);
    expect(stored).not.toContain(MARKER);
    await expect(codec.decrypt<typeof value>(stored, CTX_A)).resolves.toEqual(value);
  });

  it("refuses decryption under another tenant or another case", async () => {
    const { codec } = codecWith(randomBytes(32));
    const stored = await codec.encrypt({ note: MARKER }, CTX_A);
    await expect(
      codec.decrypt(stored, { organizationId: "org-b", caseId: "case-1" }),
    ).rejects.toThrow("tenant_access_denied");
    await expect(
      codec.decrypt(stored, { organizationId: "org-a", caseId: "case-2" }),
    ).rejects.toThrow("tenant_access_denied");
  });

  it("editing the stored identifiers to match a victim context still fails the GCM tag", async () => {
    const { codec } = codecWith(randomBytes(32));
    const stored = await codec.encrypt({ note: MARKER }, CTX_A);
    const parsed = JSON.parse(stored) as { organizationId: string; caseId: string };
    parsed.organizationId = "org-b";
    parsed.caseId = "case-9";
    const tampered = JSON.stringify(parsed);
    await expect(
      codec.decrypt(tampered, { organizationId: "org-b", caseId: "case-9" }),
    ).rejects.toThrowError(ApiError);
  });

  it("refuses blank contexts and malformed stored payloads", async () => {
    const { codec } = codecWith(randomBytes(32));
    const stored = await codec.encrypt({ note: MARKER }, CTX_A);
    await expect(codec.encrypt({ note: MARKER }, { organizationId: " ", caseId: "case-1" })).rejects.toThrow(
      "invalid_request",
    );
    await expect(codec.decrypt(stored, { organizationId: "org-a", caseId: "" })).rejects.toThrow(
      "invalid_request",
    );
    await expect(codec.decrypt("not-json", CTX_A)).rejects.toThrow("invalid_request");
    await expect(codec.decrypt(JSON.stringify({ v: 99 }), CTX_A)).rejects.toThrow("invalid_request");
  });

  it("rotation re-wraps under the new primary with the same binding", async () => {
    const keyA = randomBytes(32);
    const keyB = randomBytes(32);
    const a = codecWith(keyA);
    const storedA = await a.codec.encrypt({ note: MARKER }, CTX_A);

    const b = codecWith(keyB, [keyA]);
    // Old payload still reads through the retired key (decrypt-only).
    expect(await b.codec.decrypt<{ note: string }>(storedA, CTX_A)).toEqual({ note: MARKER });

    const rotated = await b.codec.rotate(storedA, CTX_A, b.provider.keyId);
    expect(JSON.parse(rotated).envelope.keyId).toBe(b.provider.keyId);
    expect(await b.codec.decrypt<{ note: string }>(rotated, CTX_A)).toEqual({ note: MARKER });
    await expect(
      b.codec.decrypt(rotated, { organizationId: "org-a", caseId: "case-2" }),
    ).rejects.toThrow("tenant_access_denied");

    // The rotated payload no longer reads under key A alone.
    await expect(a.codec.decrypt(rotated, CTX_A)).rejects.toThrowError(ApiError);
  });

  it("AAD derivation is ambiguity-free across the tenant/case boundary", () => {
    const left = phiAadFor({ organizationId: "org:a", caseId: "case" });
    const right = phiAadFor({ organizationId: "org", caseId: "a:case" });
    expect(left.equals(right)).toBe(false);
  });
});
