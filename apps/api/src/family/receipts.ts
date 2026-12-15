import { sign as edSign, verify as edVerify } from "node:crypto";
import { canonicalise, type SigningKeyPair } from "@sancho/governance";
import type { ContributeTier } from "@sancho/core";
import { subjectRefHash } from "./audit.js";

/**
 * Signed contribute-opt-in receipts (PR-5).
 *
 * Signature covers the canonical form of exactly the payload fields
 * {subjectRefHash, toggle, value, atISO, prevValue} — the same
 * canonicalise-then-sign pattern as governance receipts. Default signing
 * key is an ephemeral dev pair generated per app instance and LABELLED
 * `ephemeral-dev` in every receipt; production pins a real pair through
 * AppDeps (`optInReceiptSigning`) and the label becomes `pinned`.
 */

export interface OptInReceiptPayload {
  readonly subjectRefHash: string;
  readonly toggle: ContributeTier;
  readonly value: boolean;
  readonly atISO: string;
  readonly prevValue: boolean;
}

export interface SignedOptInReceipt extends OptInReceiptPayload {
  readonly signature: string;
  readonly algorithm: "Ed25519";
  readonly keyLabel: string;
  readonly devEphemeral: boolean;
}

export interface OptInReceiptSigning {
  readonly keys: SigningKeyPair;
  readonly label: string;
}

/**
 * Persistent opt-in signing resolution (F3): a dedicated opt-in key when
 * the deployer pinned one, else the receipt signing key when pinned (the
 * same reuse the deletion-certificate signer already makes), else
 * undefined so the app keeps its labelled ephemeral-dev default. Labels
 * stay honest: only a dedicated pin reads `pinned`.
 */
export function resolveOptInReceiptSigning(
  optInKeys: SigningKeyPair | undefined,
  receiptKeys: SigningKeyPair | undefined,
): OptInReceiptSigning | undefined {
  if (optInKeys !== undefined) return { keys: optInKeys, label: "pinned" };
  if (receiptKeys !== undefined) return { keys: receiptKeys, label: "receipt-signing-key" };
  return undefined;
}

function signatureMessage(payload: OptInReceiptPayload): Buffer {
  return Buffer.from(canonicalise({
    subjectRefHash: payload.subjectRefHash,
    toggle: payload.toggle,
    value: payload.value,
    atISO: payload.atISO,
    prevValue: payload.prevValue,
  }));
}

export function signOptInReceipt(
  payload: OptInReceiptPayload,
  signing: OptInReceiptSigning,
): SignedOptInReceipt {
  const signature = edSign(null, signatureMessage(payload), signing.keys.privateKeyPem).toString("hex");
  return {
    ...payload,
    signature,
    algorithm: "Ed25519",
    keyLabel: signing.label,
    devEphemeral: signing.label === "ephemeral-dev",
  };
}

/** Verify a signed opt-in receipt against a public key PEM. Fails closed. */
export function verifyOptInReceipt(receipt: SignedOptInReceipt, publicKeyPem: string): boolean {
  try {
    return edVerify(
      null,
      signatureMessage(receipt),
      publicKeyPem,
      Buffer.from(receipt.signature, "hex"),
    );
  } catch {
    return false;
  }
}

export { subjectRefHash };
