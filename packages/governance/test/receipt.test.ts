import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { canonicalise } from "../src/canonical.js";
import { digestOf } from "../src/digest.js";
import { generateSigningKeyPair } from "../src/keys.js";
import {
  RECEIPT_FIELDS,
  canonicalPublicKeyPem,
  createReceipt,
  payloadHash,
  receiptPublicKeyMatches,
  verifyReceipt,
  verifyReceiptBinding,
  type ReceiptInput,
} from "../src/receipt.js";

const SEED = 20261201;
const KEYS = generateSigningKeyPair();
const POLICY = { name: "lokahi", version: 1, rules: ["rule14"] };
const SEVEN_FIELDS = [...RECEIPT_FIELDS];

function input(overrides: Partial<ReceiptInput> = {}): ReceiptInput {
  return {
    receiptId: "10000000-0000-4000-8000-000000000001",
    timestamp: "2026-12-01T10:00:00Z",
    actor: { type: "clinician", id: "clinician-1" },
    action: "create_reminder",
    payload: { patientRef: "case-1", medicine: "SYNTHETIC" },
    policy: POLICY,
    verdict: "ALLOW",
    ...overrides,
  };
}

describe("canonicalise", () => {
  it("sorts keys so insertion order cannot change the signed bytes", () => {
    expect(canonicalise({ b: 1, a: 2 })).toBe(canonicalise({ a: 2, b: 1 }));
  });

  it("drops undefined properties", () => {
    expect(canonicalise({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it("is stable for any object under key reordering", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.integer()), (record) => {
        const flipped = Object.fromEntries(Object.entries(record).reverse());
        expect(canonicalise(record)).toBe(canonicalise(flipped));
      }),
      { seed: SEED, numRuns: 200 },
    );
  });
});

describe("digestOf", () => {
  it("is a 32-byte lowercase hex string and is order-independent", () => {
    expect(digestOf({ a: 1, b: 2 })).toMatch(/^[0-9a-f]{64}$/);
    expect(digestOf({ a: 1, b: 2 })).toBe(digestOf({ b: 2, a: 1 }));
  });
});

describe("receipt", () => {
  it("has exactly the seven Dirgha fields", () => {
    const { receipt } = createReceipt(input(), KEYS);
    expect(Object.keys(receipt).sort()).toEqual([...SEVEN_FIELDS].sort());
    expect(SEVEN_FIELDS).toHaveLength(7);
  });

  it("round-trips: a fresh receipt verifies", () => {
    const signed = createReceipt(input(), KEYS);
    expect(verifyReceipt(signed)).toBe(true);
    expect(verifyReceiptBinding(signed, input().payload, POLICY)).toBe(true);
  });

  it("commits to the payload: a changed payload fails the binding check", () => {
    const signed = createReceipt(input(), KEYS);
    expect(verifyReceipt(signed)).toBe(true);
    expect(verifyReceiptBinding(signed, { patientRef: "case-2" }, POLICY)).toBe(false);
  });

  it("fails closed on a tampered field", () => {
    const signed = createReceipt(input(), KEYS);
    const tampered = { ...signed, receipt: { ...signed.receipt, verdict: "DENY" as const } };
    expect(verifyReceipt(tampered)).toBe(false);
  });

  it("fails closed on a tampered signature", () => {
    const signed = createReceipt(input(), KEYS);
    const firstByte = signed.signature.slice(0, 2);
    const flipped = firstByte === "00" ? "01" : "00";
    const tampered = { ...signed, signature: `${flipped}${signed.signature.slice(2)}` };
    expect(verifyReceipt(tampered)).toBe(false);
  });

  it("fails closed on a malformed envelope", () => {
    expect(verifyReceipt({ receipt: {}, signature: "zz", publicKey: 1 })).toBe(false);
    expect(verifyReceipt(null)).toBe(false);
  });

  it("pinned mode (X15): the expected key verifies, a different signer does not", () => {
    const signed = createReceipt(input(), KEYS);
    expect(verifyReceipt(signed, { expectedPublicKey: KEYS.publicKeyPem })).toBe(true);
    const other = generateSigningKeyPair();
    expect(verifyReceipt(signed, { expectedPublicKey: other.publicKeyPem })).toBe(false);
    // A self-consistent receipt from the other key still fails against this pin:
    // embedded-key TOFU must not override the pin.
    const foreign = createReceipt(input(), other);
    expect(verifyReceipt(foreign)).toBe(true);
    expect(verifyReceipt(foreign, { expectedPublicKey: KEYS.publicKeyPem })).toBe(false);
  });

  it("pinned mode accepts the pin spelled with literal \\n escapes and extra whitespace", () => {
    const signed = createReceipt(input(), KEYS);
    const escaped = KEYS.publicKeyPem.replaceAll("\n", "\\n");
    expect(verifyReceipt(signed, { expectedPublicKey: escaped })).toBe(true);
    expect(receiptPublicKeyMatches(signed.publicKey, `  ${escaped}  `)).toBe(true);
    expect(canonicalPublicKeyPem(escaped)).toBe(KEYS.publicKeyPem);
  });

  it("requirePinnedKey fails closed without a pin, even for a valid embedded receipt (X15 live default)", () => {
    const signed = createReceipt(input(), KEYS);
    expect(verifyReceipt(signed, { requirePinnedKey: true })).toBe(false);
    expect(verifyReceipt(signed, { requirePinnedKey: true, expectedPublicKey: "   " })).toBe(false);
    expect(verifyReceipt(signed, { requirePinnedKey: true, expectedPublicKey: KEYS.publicKeyPem })).toBe(true);
  });

  it("pinned mode fails closed on a malformed expected key", () => {
    const signed = createReceipt(input(), KEYS);
    expect(verifyReceipt(signed, { expectedPublicKey: "not-a-pem" })).toBe(false);
    expect(receiptPublicKeyMatches(signed.publicKey, "not-a-pem")).toBe(false);
    expect(() => canonicalPublicKeyPem("not-a-pem")).toThrow();
  });

  it("payloadHash and the receipt agree", () => {
    const signed = createReceipt(input(), KEYS);
    expect(signed.receipt.payloadHash).toBe(payloadHash(input().payload));
  });
});
