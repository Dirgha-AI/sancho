import { describe, expect, it } from "vitest";
import { generateSigningKeyPair } from "../src/keys.js";
import {
  reviewSigningPayload,
  reviewVerifier,
  signClinicianReview,
  verifyClinicianReviewSignature,
} from "../src/pack-review.js";

const KEYS = generateSigningKeyPair();
const OTHER_KEYS = generateSigningKeyPair();

function draft(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    id: "review-synthetic-1",
    packId: "sancho.redflags.bundled",
    packKind: "red_flags",
    locale: "en",
    packHash: "a".repeat(64),
    reviewer: { id: "clinician-synthetic-1", role: "native_speaker_clinician" },
    reviewedOn: "2026-12-19",
    decision: "approved",
    ...overrides,
  };
}

describe("clinician review signatures", () => {
  it("signs and verifies the canonical payload without the signature field", () => {
    const signed = signClinicianReview(draft(), KEYS, "synthetic-key-1");
    expect(signed.signature.algorithm).toBe("Ed25519");
    expect(signed.signature.keyId).toBe("synthetic-key-1");
    expect(signed.signature.signatureHex).toMatch(/^[0-9a-f]{128}$/);
    expect(verifyClinicianReviewSignature(signed)).toBe(true);
    expect(reviewSigningPayload(signed)).toBe(reviewSigningPayload(draft()));
  });

  it("fails when any signed field is tampered with after signing", () => {
    const signed = signClinicianReview(draft(), KEYS, "synthetic-key-1");
    expect(verifyClinicianReviewSignature({ ...signed, decision: "rejected" })).toBe(false);
    expect(verifyClinicianReviewSignature({ ...signed, locale: "hi" })).toBe(false);
    expect(verifyClinicianReviewSignature({ ...signed, packHash: "b".repeat(64) })).toBe(false);
    expect(
      verifyClinicianReviewSignature({
        ...signed,
        signature: { ...signed.signature, signatureHex: `${"0".repeat(127)}1` },
      }),
    ).toBe(false);
  });

  it("fails closed on malformed records and signature envelopes", () => {
    expect(verifyClinicianReviewSignature(null)).toBe(false);
    expect(verifyClinicianReviewSignature({})).toBe(false);
    expect(verifyClinicianReviewSignature({ ...draft(), signature: { algorithm: "RSA" } })).toBe(false);
  });

  it("enforces pinned keys and trusted key lists", () => {
    const signed = signClinicianReview(draft(), KEYS, "synthetic-key-1");
    expect(verifyClinicianReviewSignature(signed, { expectedPublicKey: KEYS.publicKeyPem })).toBe(true);
    expect(verifyClinicianReviewSignature(signed, { expectedPublicKey: OTHER_KEYS.publicKeyPem })).toBe(false);
    expect(verifyClinicianReviewSignature(signed, { trustedPublicKeys: [OTHER_KEYS.publicKeyPem, KEYS.publicKeyPem] })).toBe(true);
    expect(verifyClinicianReviewSignature(signed, { trustedPublicKeys: [OTHER_KEYS.publicKeyPem] })).toBe(false);
    expect(verifyClinicianReviewSignature(signed, { requirePinnedKey: true })).toBe(false);
    expect(verifyClinicianReviewSignature(signed, { requirePinnedKey: true, expectedPublicKey: KEYS.publicKeyPem })).toBe(true);
  });

  it("reviewVerifier returns a fail-closed callback", () => {
    const signed = signClinicianReview(draft(), KEYS, "synthetic-key-1");
    expect(reviewVerifier()(signed)).toBe(true);
    expect(reviewVerifier({ requirePinnedKey: true })(signed)).toBe(false);
    expect(reviewVerifier({ trustedPublicKeys: [OTHER_KEYS.publicKeyPem] })(signed)).toBe(false);
    expect(reviewVerifier({ trustedPublicKeys: [KEYS.publicKeyPem] })(signed)).toBe(true);
    expect(reviewVerifier()("not-a-record")).toBe(false);
  });
});
