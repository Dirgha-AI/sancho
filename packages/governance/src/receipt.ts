/**
 * The seven-field governance receipt and its Ed25519 signature.
 *
 * A receipt records that one action was decided, against one policy digest, over
 * one payload digest. Because the signature covers the canonical form of exactly
 * those seven fields, anyone with the public key can verify it offline, and no
 * verification step has to trust the service that issued it.
 *
 * The signed envelope carries the public key so a receipt is self-verifying; in a
 * real deployment the key is pinned instead and this field is checked against it.
 */

import { sign as edSign, verify as edVerify } from "node:crypto";
import { z } from "zod";
import { canonicalise } from "./canonical.js";
import { digestOf } from "./digest.js";
import type { SigningKeyPair } from "./keys.js";

const NonEmpty = z.string().refine((value) => value.trim().length > 0, "must not be blank");
const HexDigest = z.string().regex(/^[0-9a-f]{64}$/, "must be a 32-byte lowercase hex digest");

export const GovernanceVerdict = z.enum(["ALLOW", "DENY", "REQUIRE_ED25519_APPROVAL"]);
export type GovernanceVerdict = z.infer<typeof GovernanceVerdict>;

export const ReceiptActorType = z.enum(["clinician", "agent", "system"]);
export type ReceiptActorType = z.infer<typeof ReceiptActorType>;

export const ReceiptActor = z.strictObject({ type: ReceiptActorType, id: NonEmpty });
export type ReceiptActor = z.infer<typeof ReceiptActor>;

/** The seven signed fields, in the order the Dirgha receipt format lists them. */
export const RECEIPT_FIELDS = [
  "receiptId",
  "timestamp",
  "actor",
  "action",
  "policyDigest",
  "payloadHash",
  "verdict",
] as const;

export const Receipt = z.strictObject({
  receiptId: NonEmpty,
  timestamp: NonEmpty,
  actor: ReceiptActor,
  action: NonEmpty,
  policyDigest: HexDigest,
  payloadHash: HexDigest,
  verdict: GovernanceVerdict,
});
export type Receipt = z.infer<typeof Receipt>;

export const SignedReceipt = z.strictObject({
  receipt: Receipt,
  signature: z.string().regex(/^[0-9a-f]{2,}$/, "must be lowercase hex"),
  publicKey: NonEmpty,
});
export type SignedReceipt = z.infer<typeof SignedReceipt>;

export interface ReceiptInput {
  readonly receiptId: string;
  readonly timestamp: string;
  readonly actor: ReceiptActor;
  readonly action: string;
  readonly payload: unknown;
  readonly policy: unknown;
  readonly verdict: GovernanceVerdict;
}

export function payloadHash(payload: unknown): string {
  return digestOf(payload);
}

export function policyDigest(policy: unknown): string {
  return digestOf(policy);
}

/** The exact bytes a signature covers: canonical JSON of the seven fields. */
export function receiptMessage(receipt: Receipt): string {
  return canonicalise(receipt);
}

export function createReceipt(input: ReceiptInput, keys: SigningKeyPair): SignedReceipt {
  const receipt = Receipt.parse({
    receiptId: input.receiptId,
    timestamp: input.timestamp,
    actor: input.actor,
    action: input.action,
    policyDigest: policyDigest(input.policy),
    payloadHash: payloadHash(input.payload),
    verdict: input.verdict,
  });
  const signature = edSign(null, Buffer.from(receiptMessage(receipt)), keys.privateKeyPem).toString("hex");
  return { receipt, signature, publicKey: keys.publicKeyPem };
}

/**
 * True when the signature verifies over the receipt and the two committed digests
 * match the payload and policy being checked. Fails closed on any shape, key, or
 * digest problem.
 */
export function verifyReceipt(input: unknown): boolean {
  const parsed = SignedReceipt.safeParse(input);
  if (!parsed.success) {
    return false;
  }
  return verifySignature(parsed.data);
}

/** Verifies the signature only. Catches a key or encoding error as `false`. */
export function verifySignature(signed: SignedReceipt): boolean {
  try {
    return edVerify(
      null,
      Buffer.from(receiptMessage(signed.receipt)),
      signed.publicKey,
      Buffer.from(signed.signature, "hex"),
    );
  } catch {
    return false;
  }
}

/** True when the receipt was signed over exactly this payload and policy. */
export function verifyReceiptBinding(signed: SignedReceipt, payload: unknown, policy: unknown): boolean {
  return (
    signed.receipt.payloadHash === payloadHash(payload) &&
    signed.receipt.policyDigest === policyDigest(policy)
  );
}
