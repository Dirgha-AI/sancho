/**
 * Receipt issuance for a clinician approval.
 *
 * The signed payload commits to the case ID and the exact stored prescription,
 * and the policy digest commits to the one policy an approval receipt is issued
 * under. A store can therefore refuse a receipt that is not bound to the
 * prescription it is persisted beside, instead of persisting a signature over
 * unrelated fields.
 */

import { createPrivateKey, createPublicKey } from "node:crypto";
import type { Prescription } from "@sancho/core";
import {
  SignedReceipt,
  createReceipt,
  verifyReceipt,
  verifyReceiptBinding,
  type SigningKeyPair,
} from "@sancho/governance";

export const APPROVAL_RECEIPT_POLICY = {
  name: "sancho",
  version: 1,
  action: "approve_instruction",
  rule: "14",
  verdict: "ALLOW",
} as const;

export function approvalReceiptPayload(caseId: string, prescription: Prescription): unknown {
  return { caseId, prescription };
}

export function issueApprovalReceipt(input: {
  readonly receiptId: string;
  readonly caseId: string;
  readonly prescription: Prescription;
  readonly keys: SigningKeyPair;
}): SignedReceipt {
  const { prescription } = input;
  const signed = createReceipt(
    {
      receiptId: input.receiptId,
      timestamp: prescription.approvedAtISO,
      actor: { type: "clinician", id: prescription.clinicianId },
      action: "approve_instruction",
      payload: approvalReceiptPayload(input.caseId, prescription),
      policy: APPROVAL_RECEIPT_POLICY,
      verdict: "ALLOW",
    },
    input.keys,
  );
  if (!verifyReceipt(signed)) {
    throw new Error("receipt signing failed");
  }
  return signed;
}

/**
 * Trust options for approval-receipt verification (X15). `expectedPublicKey`
 * is the pinned Ed25519 public key receipts must be signed under;
 * `requirePinnedKey` refuses embedded-key TOFU outright (the live default).
 */
export interface ApprovalReceiptTrustOptions {
  readonly expectedPublicKey?: string;
  readonly requirePinnedKey?: boolean;
}

/**
 * Resolves the verification trust for a deployment: an explicit pin wins,
 * else the signing key's own public half is the pin (a server only persists
 * receipts it issued under its pinned key), else live mode requires a pin
 * and demo mode keeps embedded-key verification. Pure; `server.ts` wires it
 * into the case stores.
 */
export function resolveApprovalReceiptTrust(input: {
  readonly demoMode: boolean;
  readonly pinnedPublicKey?: string;
  readonly signingPublicKey?: string;
}): ApprovalReceiptTrustOptions {
  const pin = (input.pinnedPublicKey ?? "").trim() || (input.signingPublicKey ?? "").trim();
  if (pin.length > 0) {
    return { expectedPublicKey: pin };
  }
  return input.demoMode ? {} : { requirePinnedKey: true };
}

/**
 * True only for a well-formed receipt whose signature validates and whose
 * digests bind it to exactly this case, prescription and policy. Fails closed
 * on any shape, key, field or digest problem. With trust options (X15) the
 * embedded key must also be the pinned expected key; `requirePinnedKey`
 * without one refuses embedded-key TOFU entirely.
 */
export function approvalReceiptValidFor(
  receipt: unknown,
  caseId: string,
  prescription: Prescription,
  options: ApprovalReceiptTrustOptions = {},
): receipt is SignedReceipt {
  const parsed = SignedReceipt.safeParse(receipt);
  if (!parsed.success) {
    return false;
  }
  const signed = parsed.data;
  return (
    signed.receipt.action === "approve_instruction" &&
    signed.receipt.verdict === "ALLOW" &&
    signed.receipt.timestamp === prescription.approvedAtISO &&
    signed.receipt.actor.type === "clinician" &&
    signed.receipt.actor.id === prescription.clinicianId &&
    verifyReceipt(signed, {
      ...(options.expectedPublicKey === undefined ? {} : { expectedPublicKey: options.expectedPublicKey }),
      ...(options.requirePinnedKey === undefined ? {} : { requirePinnedKey: options.requirePinnedKey }),
    }) &&
    verifyReceiptBinding(signed, approvalReceiptPayload(caseId, prescription), APPROVAL_RECEIPT_POLICY)
  );
}

/**
 * Derives the public half of an Ed25519 signing key from its PKCS#8 PEM private
 * key, so a configured key cannot embed a mismatched public key. A literal
 * `\n` sequence is accepted because PEM text is commonly carried that way in
 * an environment variable.
 */
export function signingKeyPairFromPrivateKeyPem(pem: string): SigningKeyPair {
  const normalized = pem.includes("\\n") ? pem.replaceAll("\\n", "\n") : pem;
  const privateKey = createPrivateKey(normalized.trim());
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("receipt signing key must be Ed25519");
  }
  const exported = createPublicKey(privateKey).export({ type: "spki", format: "pem" });
  const publicKeyPem = typeof exported === "string" ? exported : exported.toString("utf8");
  return { privateKeyPem: normalized.trim(), publicKeyPem };
}
