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

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  APPROVAL_RECORD_SCHEMA_FILE,
  SignedReceipt,
  approvalRecordFromSignedReceipt,
  approvalRecordViolations,
  payloadHash,
  verifyReceipt,
} from "@sancho/governance";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
let approvalRecordSchema: Record<string, unknown> | null = null;

function sharedApprovalRecordSchema(): Record<string, unknown> {
  approvalRecordSchema ??= JSON.parse(readFileSync(join(REPO_ROOT, APPROVAL_RECORD_SCHEMA_FILE), "utf8")) as Record<string, unknown>;
  return approvalRecordSchema;
}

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
  const payloadDigest = payloadHash(payload);
  const record = approvalRecordFromSignedReceipt(signed, {
    workspaceId: "sancho",
    target: signed.receipt.action,
    summary: `${signed.receipt.actor.id} approves ${signed.receipt.action}`,
    inputDigest: payloadDigest,
  });
  return (
    trustedPublicKeys.includes(signed.publicKey) &&
    signed.receipt.action === "approve_instruction" &&
    signed.receipt.actor.type === "clinician" &&
    signed.receipt.payloadHash === payloadDigest &&
    verifyReceipt(signed) &&
    approvalRecordViolations(record, sharedApprovalRecordSchema()).length === 0
  );
}
