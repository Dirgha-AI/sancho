/**
 * Ed25519 signing keys for receipts and clinician approvals.
 *
 * Node's built-in WebCrypto/OpenSSL Ed25519 support is used, so the server side
 * needs no extra dependency. Both keys are SPKI/PKCS#8 PEM, which is what an
 * offline verifier on another machine can be handed.
 */

import { generateKeyPairSync } from "node:crypto";

export interface SigningKeyPair {
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
}

export const ED25519_ALGORITHM = "Ed25519" as const;

export function generateSigningKeyPair(): SigningKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}
