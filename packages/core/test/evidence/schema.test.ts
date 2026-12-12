import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ArtifactPath,
  EVIDENCE_PACK_VERSION,
  EvidenceReceipts,
  QuoteSpan,
  SanchoEvidencePackV1,
  SubjectRef,
  manifestPayload,
  subjectRefFor,
  type SanchoEvidencePackV1 as Pack,
} from "../../src/evidence/index.js";

/**
 * Types-only evidence subset: schema shapes and the subject pseudonym helper.
 * Builder/verifier behavior (manifest digest, signature, receipt chain checks) is
 * deferred with the action-receipt primitives and is not exercised here.
 */

const NOW = "2026-12-08T10:00:00.000Z";
const HEX64 = "a".repeat(64);
const SIG86 = "A".repeat(86);

function validPack(overrides: Record<string, unknown> = {}): Pack {
  const pack = {
    pack_id: "pack-0001",
    version: EVIDENCE_PACK_VERSION,
    created_at: NOW,
    case_id: "case-0001",
    tenant_id: "tenant-synthetic",
    subject_ref: `subject:${"b".repeat(64)}`,
    consent: { scope: "research_personal", consent_digest: HEX64, withdrawn_at: null },
    receipts: { chain_head: HEX64, count: 0, receipt_digests: [] },
    claims: [
      {
        claim_id: "claim-1",
        text: "A synthetic claim for schema testing.",
        grade: "C",
        confidence: 0.4,
        sources: [
          {
            source_id: "source-1",
            kind: "model_synthesis",
            citation: "synthetic source",
            retrieved_at: NOW,
          },
        ],
        counterexamples: [],
        status: "uncertain",
      },
    ],
    artifacts: [{ path: "artifacts/summary.md", media_type: "text/markdown", sha256: HEX64, bytes: 10 }],
    limitations: ["Synthetic test data; not a clinical record."],
    model_registry: [{ model_id: "synthetic-model", provider: "synthetic", version: "0.0.0" }],
    verifier: { name: "synthetic-verifier", version: "1.0.0" },
    manifest_sha256: HEX64,
    signature: { alg: "ed25519", key_id: "ed25519:synthetic", sig: SIG86 },
    ...overrides,
  };
  return pack as unknown as Pack;
}

describe("evidence pack schema", () => {
  it("accepts a complete pack, including a research_personal consent scope", () => {
    expect(SanchoEvidencePackV1.safeParse(validPack()).success).toBe(true);
    expect(EVIDENCE_PACK_VERSION).toBe("sancho.evidence-pack.v1");
  });

  it("manifestPayload strips only the manifest hash and signature", () => {
    const pack = validPack();
    const payload = manifestPayload(pack);
    expect(payload.pack_id).toBe("pack-0001");
    expect(payload).not.toHaveProperty("manifest_sha256");
    expect(payload).not.toHaveProperty("signature");
    expect(Object.keys(payload)).toHaveLength(Object.keys(pack).length - 2);
    expect(pack.manifest_sha256).toBe(HEX64);
  });

  it("rejects duplicate claim ids and duplicate artifact paths", () => {
    const claim = validPack().claims[0];
    const dupClaims = validPack({ claims: [claim, claim] });
    expect(SanchoEvidencePackV1.safeParse(dupClaims).success).toBe(false);

    const artifact = validPack().artifacts[0];
    const dupArtifacts = validPack({ artifacts: [artifact, artifact] });
    expect(SanchoEvidencePackV1.safeParse(dupArtifacts).success).toBe(false);
  });

  it("rejects a receipts summary whose count disagrees with its digests", () => {
    expect(
      EvidenceReceipts.safeParse({ chain_head: HEX64, count: 2, receipt_digests: [HEX64] }).success,
    ).toBe(false);
    expect(
      EvidenceReceipts.safeParse({ chain_head: HEX64, count: 1, receipt_digests: [HEX64] }).success,
    ).toBe(true);
  });
});

describe("SubjectRef", () => {
  it("accepts only subject:<64 lowercase hex>", () => {
    expect(SubjectRef.safeParse(`subject:${"b".repeat(64)}`).success).toBe(true);
    expect(SubjectRef.safeParse("patient-1").success).toBe(false);
    expect(SubjectRef.safeParse(`case_${"b".repeat(32)}`).success).toBe(false);
    expect(SubjectRef.safeParse(`subject:${"B".repeat(64)}`).success).toBe(false);
    expect(SubjectRef.safeParse(`subject:${"b".repeat(63)}`).success).toBe(false);
  });
});

describe("ArtifactPath", () => {
  it("accepts relative POSIX paths and rejects absolute, parent and empty segments", () => {
    expect(ArtifactPath.safeParse("artifacts/summary.md").success).toBe(true);
    for (const bad of ["", "/abs/path.md", "../up.md", "a/../b.md", "a//b.md", "a\\b.md", "./x.md"]) {
      expect(ArtifactPath.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe("QuoteSpan", () => {
  it("rejects a span whose start is after its end", () => {
    expect(QuoteSpan.safeParse({ start: 0, end: 12, text_digest: HEX64 }).success).toBe(true);
    expect(QuoteSpan.safeParse({ start: 13, end: 12, text_digest: HEX64 }).success).toBe(false);
  });
});

describe("subjectRefFor", () => {
  it("is HMAC-SHA-256 subject:<64 hex>, deterministic per secret and subject", () => {
    const expected = `subject:${createHmac("sha256", "test-secret").update("patient-1", "utf8").digest("hex")}`;
    expect(subjectRefFor("test-secret", "patient-1")).toBe(expected);
    expect(subjectRefFor("test-secret", "patient-1")).toMatch(/^subject:[0-9a-f]{64}$/);
    expect(subjectRefFor("test-secret", "patient-2")).not.toBe(expected);
    expect(subjectRefFor("other-secret", "patient-1")).not.toBe(expected);
    expect(SubjectRef.safeParse(subjectRefFor("test-secret", "patient-1")).success).toBe(true);
  });

  it("throws on a blank secret or a blank subject", () => {
    expect(() => subjectRefFor("", "patient-1")).toThrow(TypeError);
    expect(() => subjectRefFor("   ", "patient-1")).toThrow(TypeError);
    expect(() => subjectRefFor("test-secret", "")).toThrow(TypeError);
    expect(() => subjectRefFor("test-secret", "  ")).toThrow(TypeError);
  });
});
