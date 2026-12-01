/**
 * Hashing for receipts. BLAKE3 is the canonical receipt hash (the Dirgha format);
 * it is a small, audited, dependency-free implementation that also runs in a browser,
 * so a receipt can be verified offline without trusting a server.
 */

import { blake3 } from "@noble/hashes/blake3.js";
import { canonicalise } from "./canonical.js";

const encoder = new TextEncoder();

export function blake3Hex(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? encoder.encode(input) : input;
  return Buffer.from(blake3(bytes)).toString("hex");
}

/** BLAKE3 of the canonical JSON of a value. Used for payloads and policy digests. */
export function digestOf(value: unknown): string {
  return blake3Hex(canonicalise(value));
}
