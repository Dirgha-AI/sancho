import { describe, expect, it } from "vitest";
import demoReceipt from "./demo-receipt.json";
import { blake3Hex, canonicalise, payloadMatches, verifySignedReceipt, type SignedReceipt } from "./verify";

const signed = demoReceipt as SignedReceipt;

describe("canonicalise", () => {
  it("sorts keys so insertion order cannot change the signed bytes", () => {
    expect(canonicalise({ b: 1, a: 2 })).toBe(canonicalise({ a: 2, b: 1 }));
  });
});

describe("blake3Hex", () => {
  it("matches the empty-input BLAKE3 vector", () => {
    expect(blake3Hex("")).toBe("af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262");
  });
});

describe("verifySignedReceipt", () => {
  it("verifies the demo receipt with WebCrypto and no network", async () => {
    const result = await verifySignedReceipt(signed);
    expect(result).toEqual({ valid: true, reason: "signature_valid" });
  });

  it("fails when a signed field is tampered with", async () => {
    const tampered: SignedReceipt = {
      ...signed,
      receipt: { ...signed.receipt, payloadHash: "0".repeat(64) },
    };
    const result = await verifySignedReceipt(tampered);
    expect(result.valid).toBe(false);
  });

  it("fails when the signature is tampered with", async () => {
    const flipped = signed.signature.startsWith("00") ? `01${signed.signature.slice(2)}` : `00${signed.signature.slice(2)}`;
    const result = await verifySignedReceipt({ ...signed, signature: flipped });
    expect(result.valid).toBe(false);
  });

  it("fails closed on a malformed envelope", async () => {
    const result = await verifySignedReceipt({ receipt: signed.receipt, signature: "zz", publicKey: "not-a-pem" });
    expect(result.valid).toBe(false);
  });
});

describe("payloadMatches", () => {
  it("is true for the payload the receipt was signed over", () => {
    const payload = { caseRef: "case-demo-1", medicine: "SYNTH-A", strength: "500 mg", when: "morning", language: "hi" };
    expect(payloadMatches(signed, payload)).toBe(true);
  });

  it("is false for a different payload", () => {
    expect(payloadMatches(signed, { caseRef: "case-other" })).toBe(false);
  });
});
