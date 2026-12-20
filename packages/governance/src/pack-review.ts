/**
 * Ed25519 signing and offline verification for clinician pack-review records.
 *
 * The signed payload is the canonical JSON of the review record without its
 * `signature` field, matching `reviewRecordSigningPayload` in `@sancho/core`.
 * Signatures prove the record has not changed since whoever held the key signed
 * it; pinning trusted reviewer keys is the caller's responsibility (live API
 * routes fail closed when no trusted reviewer key is configured).
 */

import { sign as edSign, verify as edVerify } from "node:crypto";
import { canonicalise } from "./canonical.js";
import type { SigningKeyPair } from "./keys.js";
import { receiptPublicKeyMatches } from "./receipt.js";

export interface ReviewSignatureEnvelope {
  readonly algorithm: "Ed25519";
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly signatureHex: string;
}

const SIGNATURE_HEX = /^[0-9a-f]{128}$/;

function normalizePemText(pem: string): string {
  return pem.includes("\\n") ? pem.replaceAll("\\n", "\n") : pem;
}

/** Canonical JSON of a review record without its signature field. */
export function reviewSigningPayload(record: unknown): string {
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    throw new Error("review record must be an object");
  }
  const { signature: _signature, ...unsigned } = record as Record<string, unknown>;
  return canonicalise(unsigned);
}

/** Signs a review record draft (fields without `signature`) and returns the complete record. */
export function signClinicianReview<T extends Record<string, unknown>>(
  draft: T,
  keys: SigningKeyPair,
  keyId: string,
): T & { readonly signature: ReviewSignatureEnvelope } {
  if (typeof draft !== "object" || draft === null || Array.isArray(draft)) {
    throw new Error("review draft must be an object");
  }
  const { signature: _existing, ...unsigned } = draft as Record<string, unknown>;
  const payload = canonicalise(unsigned);
  const signatureHex = edSign(null, Buffer.from(payload), keys.privateKeyPem).toString("hex");
  return {
    ...(unsigned as T),
    signature: {
      algorithm: "Ed25519",
      keyId,
      publicKeyPem: keys.publicKeyPem,
      signatureHex,
    },
  };
}

export interface ReviewVerificationOptions {
  /** Pinned expected Ed25519 public key (SPKI PEM). */
  readonly expectedPublicKey?: string;
  /** Any one of these pinned keys may verify the record. */
  readonly trustedPublicKeys?: readonly string[];
  /** When true and no pinned key is supplied, embedded-key verification is refused. */
  readonly requirePinnedKey?: boolean;
}

function signatureEnvelope(value: unknown): ReviewSignatureEnvelope | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const envelope = value as Record<string, unknown>;
  if (
    envelope.algorithm !== "Ed25519" ||
    typeof envelope.keyId !== "string" ||
    envelope.keyId.trim().length === 0 ||
    typeof envelope.publicKeyPem !== "string" ||
    envelope.publicKeyPem.trim().length === 0 ||
    typeof envelope.signatureHex !== "string" ||
    !SIGNATURE_HEX.test(envelope.signatureHex)
  ) {
    return undefined;
  }
  return envelope as unknown as ReviewSignatureEnvelope;
}

function verifyWithKey(record: unknown, envelope: ReviewSignatureEnvelope, publicKeyPem: string): boolean {
  try {
    if (!receiptPublicKeyMatches(envelope.publicKeyPem, publicKeyPem)) return false;
    return edVerify(
      null,
      Buffer.from(reviewSigningPayload(record)),
      normalizePemText(publicKeyPem),
      Buffer.from(envelope.signatureHex, "hex"),
    );
  } catch {
    return false;
  }
}

/** Verifies a review record's Ed25519 signature. Any malformed input or key fails closed as `false`. */
export function verifyClinicianReviewSignature(
  record: unknown,
  options: ReviewVerificationOptions = {},
): boolean {
  if (typeof record !== "object" || record === null || Array.isArray(record)) return false;
  const envelope = signatureEnvelope((record as Record<string, unknown>).signature);
  if (envelope === undefined) return false;
  const trusted = (options.trustedPublicKeys ?? []).map((key) => key.trim()).filter((key) => key.length > 0);
  const expected = (options.expectedPublicKey ?? "").trim();
  if (expected.length > 0) {
    return verifyWithKey(record, envelope, expected);
  }
  if (trusted.length > 0) {
    return trusted.some((key) => verifyWithKey(record, envelope, key));
  }
  if (options.requirePinnedKey === true) return false;
  return verifyWithKey(record, envelope, envelope.publicKeyPem);
}

/** Builds a fail-closed verifier callback for core review-state resolution. */
export function reviewVerifier(
  options: ReviewVerificationOptions = {},
): (record: unknown) => boolean {
  return (record) => verifyClinicianReviewSignature(record, options);
}
