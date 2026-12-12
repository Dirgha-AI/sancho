import { createHash, sign as edSign, verify as edVerify } from "node:crypto";
import { canonicalise, generateSigningKeyPair, type SigningKeyPair } from "@sancho/governance";
import { z } from "zod";

/**
 * Signed deletion certificates (E5-T4 PR3). A certificate is the register's
 * durable proof that one case was purged: routing/digest fields and shred
 * counts only — never a raw case id, clinical content, or free text (design
 * §3.5). Signing reuses the governance Ed25519 pattern exactly as receipts do
 * (`packages/governance/src/receipt.ts`): sign the canonical JSON of the
 * payload with Node's Ed25519, carry the public key in the envelope so it is
 * self-verifying, and rely on a pinned key check (`trustedPublicKeys`) for
 * deployment-grade verification.
 */

const NonEmpty = z.string().refine((value) => value.trim().length > 0, "must not be blank");
const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, "must be a sha256 hex digest");

/** Counts of the references shredded with the case. Counts only — never content. */
export const DeletionCertificateCounts = z.strictObject({
  facts: z.number().int().nonnegative(),
  answers: z.number().int().nonnegative(),
  ocrCandidates: z.number().int().nonnegative(),
  prescriptions: z.number().int().nonnegative(),
  consents: z.number().int().nonnegative(),
  auditEvents: z.number().int().nonnegative(),
  provenanceEntries: z.number().int().nonnegative(),
  mediaBlobs: z.number().int().nonnegative(),
  receiptPresent: z.boolean(),
});
export type DeletionCertificateCounts = {
  facts: number;
  answers: number;
  ocrCandidates: number;
  prescriptions: number;
  consents: number;
  auditEvents: number;
  provenanceEntries: number;
  mediaBlobs: number;
  receiptPresent: boolean;
};

/** The signed payload, exactly the certificate record of design §3.5 (task field names). */
export const DeletionCertificatePayload = z.strictObject({
  /** The deletion request id (`DeletionRequest.id`); the poll handle, never a case id. */
  requestId: NonEmpty,
  /** Domain-separated SHA-256 of (orgId, caseId) — see `deletionCaseIdDigest`. Never the raw case id. */
  caseRefHash: Sha256Hex,
  orgId: NonEmpty,
  /** ISO instant the purge completed (`purgedAtISO` on the register entry). */
  purgedAt: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "must be an ISO instant"),
  /** Digest of the tombstone/shred manifest (counts-bound), as stored on the register entry. */
  tombstoneDigest: Sha256Hex,
  counts: DeletionCertificateCounts,
});
export type DeletionCertificatePayload = z.infer<typeof DeletionCertificatePayload>;

/** A certificate payload plus its Ed25519 signature envelope, mirroring `SignedReceipt`. */
export const SignedDeletionCertificate = z.strictObject({
  requestId: NonEmpty,
  caseRefHash: Sha256Hex,
  orgId: NonEmpty,
  purgedAt: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "must be an ISO instant"),
  tombstoneDigest: Sha256Hex,
  counts: DeletionCertificateCounts,
  signature: z.string().regex(/^[0-9a-f]{128}$/, "must be a 64-byte lowercase hex Ed25519 signature"),
  publicKey: NonEmpty,
  /** Identifies how the signing key was provisioned. Ephemeral keys are labelled, never silent. */
  keyLabel: NonEmpty,
  algorithm: z.literal("Ed25519"),
});
export type SignedDeletionCertificate = z.infer<typeof SignedDeletionCertificate>;

/** Label carried by certificates signed with a per-process ephemeral key (see `createApp` receipt keys). */
export const EPHEMERAL_DELETION_KEY_LABEL = "ephemeral-dev" as const;

export interface DeletionCertificateSigner {
  readonly keys: SigningKeyPair;
  keyLabel: string;
}

/**
 * A fresh ephemeral signer, labelled `ephemeral-dev`. Issued certificates
 * verify from their embedded public key, but the signing identity does not
 * survive the process — production callers pin a key pair via the worker
 * deps (e.g. derived with `signingKeyPairFromPrivateKeyPem`, the receipt
 * key path) instead of accepting this default.
 */
export function ephemeralDeletionCertificateSigner(): DeletionCertificateSigner {
  return { keys: generateSigningKeyPair(), keyLabel: EPHEMERAL_DELETION_KEY_LABEL };
}

function payloadOf(certificate: SignedDeletionCertificate): DeletionCertificatePayload {
  return {
    requestId: certificate.requestId,
    caseRefHash: certificate.caseRefHash,
    orgId: certificate.orgId,
    purgedAt: certificate.purgedAt,
    tombstoneDigest: certificate.tombstoneDigest,
    counts: certificate.counts,
  };
}

/**
 * The exact bytes a signature covers: canonical JSON of a domain-separated
 * envelope around the payload, so a deletion-certificate signature can never
 * be replayed as a receipt (or any other signed artefact).
 */
export function deletionCertificateMessage(payload: DeletionCertificatePayload): string {
  return canonicalise({ kind: "sancho-deletion-certificate-v1", certificate: payload });
}

/** Issues and self-verifies a signed certificate. Throws on a malformed payload or a bad key. */
export function issueDeletionCertificate(
  payload: DeletionCertificatePayload,
  keys: SigningKeyPair,
  keyLabel: string = EPHEMERAL_DELETION_KEY_LABEL,
): SignedDeletionCertificate {
  const parsed = DeletionCertificatePayload.parse(payload);
  if (keyLabel.trim().length === 0) {
    throw new Error("deletion certificate keyLabel must not be blank");
  }
  const signature = edSign(null, Buffer.from(deletionCertificateMessage(parsed)), keys.privateKeyPem).toString("hex");
  const signed: SignedDeletionCertificate = {
    ...parsed,
    signature,
    publicKey: keys.publicKeyPem,
    keyLabel,
    algorithm: "Ed25519",
  };
  if (!verifyDeletionCertificate(signed)) {
    throw new Error("deletion certificate signing failed");
  }
  return signed;
}

/**
 * True when the envelope is well-formed, the signature verifies over the
 * payload, and — when `trustedPublicKeys` is supplied — the embedded public
 * key is one of them. Fails closed on any shape, key, or signature problem,
 * mirroring governance `verifyReceipt`.
 */
export function verifyDeletionCertificate(
  input: unknown,
  trustedPublicKeys?: readonly string[],
): boolean {
  const parsed = SignedDeletionCertificate.safeParse(input);
  if (!parsed.success) {
    return false;
  }
  if (trustedPublicKeys !== undefined && !trustedPublicKeys.includes(parsed.data.publicKey)) {
    return false;
  }
  try {
    return edVerify(
      null,
      Buffer.from(deletionCertificateMessage(payloadOf(parsed.data))),
      parsed.data.publicKey,
      Buffer.from(parsed.data.signature, "hex"),
    );
  } catch {
    return false;
  }
}

/** SHA-256 over the canonical signed envelope; stored as the register `certificateDigest`. */
export function deletionCertificateDigest(certificate: SignedDeletionCertificate): string {
  const parsed = SignedDeletionCertificate.parse(certificate);
  return createHash("sha256").update(canonicalise(parsed)).digest("hex");
}
