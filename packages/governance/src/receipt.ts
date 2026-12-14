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

import { createPublicKey, sign as edSign, verify as edVerify } from "node:crypto";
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

export interface ReceiptVerificationOptions {
  /**
   * Pinned expected Ed25519 public key (SPKI PEM). When supplied (non-blank),
   * the receipt's embedded public key must canonicalise to exactly this key
   * and the signature must verify under it — a self-consistent envelope
   * signed by any other key is refused (X15 trust pinning). A literal `\n`
   * sequence is accepted, as PEM text is commonly carried that way in env.
   */
  readonly expectedPublicKey?: string;
  /**
   * When true, embedded-key trust-on-first-use is refused: without a
   * non-blank `expectedPublicKey` verification fails closed. Live-mode
   * verifiers set this so a proof carrying its own key is never accepted
   * as clinic-issued.
   */
  readonly requirePinnedKey?: boolean;
}

/** Normalises PEM text carried with literal `\n` escapes (env-var spelling). */
function normalizePemText(pem: string): string {
  return pem.includes("\\n") ? pem.replaceAll("\\n", "\n") : pem;
}

/**
 * Canonical SPKI PEM for an Ed25519 public key: parses the key and re-exports
 * it, so whitespace/line-wrap differences in how a pin was spelled cannot
 * change which key is compared. Throws on a malformed or non-Ed25519 key;
 * callers that fail closed catch and refuse.
 */
export function canonicalPublicKeyPem(pem: string): string {
  const key = createPublicKey(normalizePemText(pem).trim());
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("public key must be Ed25519");
  }
  const exported = key.export({ type: "spki", format: "pem" });
  return typeof exported === "string" ? exported : exported.toString("utf8");
}

/** True when both PEMs parse as the same Ed25519 public key. Malformed input is `false`, never a throw. */
export function receiptPublicKeyMatches(embeddedPublicKey: string, expectedPublicKey: string): boolean {
  try {
    return canonicalPublicKeyPem(embeddedPublicKey) === canonicalPublicKeyPem(expectedPublicKey);
  } catch {
    return false;
  }
}

/**
 * True when the signature verifies over the receipt and the two committed digests
 * match the payload and policy being checked. Fails closed on any shape, key, or
 * digest problem.
 *
 * Trust modes (X15): with no options this keeps the historical embedded-key
 * behaviour (the envelope is self-verifying: it proves the record has not
 * changed since whoever held the embedded key signed it). With
 * `expectedPublicKey` the embedded key must be exactly that pinned key. With
 * `requirePinnedKey` and no expected key it always fails closed — that is
 * the live-mode default, where embedded-key TOFU is not trust.
 */
export function verifyReceipt(input: unknown, options: ReceiptVerificationOptions = {}): boolean {
  const parsed = SignedReceipt.safeParse(input);
  if (!parsed.success) {
    return false;
  }
  const expected = (options.expectedPublicKey ?? "").trim();
  if (expected.length > 0) {
    return (
      receiptPublicKeyMatches(parsed.data.publicKey, expected) &&
      verifySignatureWithKey(parsed.data, expected)
    );
  }
  if (options.requirePinnedKey === true) {
    return false;
  }
  return verifySignature(parsed.data);
}

/** Verifies the signature only, under the envelope's embedded key. Catches a key or encoding error as `false`. */
export function verifySignature(signed: SignedReceipt): boolean {
  return verifySignatureWithKey(signed, signed.publicKey);
}

/** Verifies the signature under an explicit public key. Catches a key or encoding error as `false`. */
export function verifySignatureWithKey(signed: SignedReceipt, publicKeyPem: string): boolean {
  try {
    return edVerify(
      null,
      Buffer.from(receiptMessage(signed.receipt)),
      normalizePemText(publicKeyPem),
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
