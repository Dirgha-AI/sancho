/**
 * Server-side verification of a clinician approval (demo Scene 5).
 *
 * When trusted keys are configured, an approval is only accepted if it carries an
 * Ed25519 signature, produced by a trusted clinician key, over the exact payload
 * being approved. Stripping the signature — or changing the payload after signing —
 * is refused. This is the "Rule 14" refusal made visible: no patient-facing
 * instruction exists without a signed, verified record.
 *
 * Uses `@sancho/governance` so the canonical form, BLAKE3 hash and Ed25519 check are
 * the same ones the browser verifier and the Python crew use.
 */

import { SignedReceipt, payloadHash, verifyReceipt } from "@sancho/governance";

export function approvalSignatureValid(
  signature: unknown,
  payload: unknown,
  trustedPublicKeys: readonly string[],
): boolean {
  if (trustedPublicKeys.length === 0) {
    return false;
  }
  const parsed = SignedReceipt.safeParse(signature);
  if (!parsed.success) {
    return false;
  }
  const signed = parsed.data;
  return (
    trustedPublicKeys.includes(signed.publicKey) &&
    signed.receipt.action === "approve_instruction" &&
    signed.receipt.actor.type === "clinician" &&
    signed.receipt.payloadHash === payloadHash(payload) &&
    verifyReceipt(signed)
  );
}
