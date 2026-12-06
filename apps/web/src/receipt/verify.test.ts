import { describe, expect, it } from "vitest";
import demoReceipt from "./demo-receipt.json";
import {
  blake3Hex,
  canonicalise,
  parseSignedReceipt,
  parseSignedReceiptJson,
  payloadMatches,
  verifySignedReceipt,
  type SignedReceipt,
} from "./verify";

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

describe("parseSignedReceipt", () => {
  function mutated(mutate: (draft: Record<string, unknown>) => void): unknown {
    const draft = JSON.parse(JSON.stringify(signed)) as Record<string, unknown>;
    mutate(draft);
    return draft;
  }

  function receiptOf(draft: Record<string, unknown>): Record<string, unknown> {
    return draft.receipt as Record<string, unknown>;
  }

  it("accepts the demo receipt as an object and as pasted JSON", () => {
    expect(parseSignedReceipt(signed)).toEqual(signed);
    expect(parseSignedReceiptJson(JSON.stringify(signed))).toEqual(signed);
    expect(parseSignedReceiptJson(`  ${JSON.stringify(signed)}\n`)).toEqual(signed);
  });

  it("rejects pasted text that is not a SignedReceipt", () => {
    expect(parseSignedReceiptJson("")).toBeUndefined();
    expect(parseSignedReceiptJson("not json")).toBeUndefined();
    expect(parseSignedReceiptJson('{"receipt": {}}')).toBeUndefined();
    expect(parseSignedReceiptJson("null")).toBeUndefined();
    expect(parseSignedReceiptJson("[]")).toBeUndefined();
  });

  it("rejects any envelope that is not exactly the seven signed fields plus signature and key", () => {
    const cases: readonly [string, (draft: Record<string, unknown>) => void][] = [
      ["extra top-level key", (draft) => { draft.extra = 1; }],
      ["missing signature", (draft) => { delete draft.signature; }],
      ["extra receipt field", (draft) => { receiptOf(draft).extra = 1; }],
      ["missing receipt field", (draft) => { delete receiptOf(draft).verdict; }],
      ["missing actor id", (draft) => { delete (receiptOf(draft).actor as Record<string, unknown>).id; }],
      ["unknown actor type", (draft) => { (receiptOf(draft).actor as Record<string, unknown>).type = "robot"; }],
      ["blank receiptId", (draft) => { receiptOf(draft).receiptId = "  "; }],
      ["uppercase payloadHash", (draft) => { receiptOf(draft).payloadHash = (receiptOf(draft).payloadHash as string).toUpperCase(); }],
      ["short policyDigest", (draft) => { receiptOf(draft).policyDigest = "ab12"; }],
      ["unknown verdict", (draft) => { receiptOf(draft).verdict = "MAYBE"; }],
      ["short signature", (draft) => { draft.signature = "ab12"; }],
      ["non-hex signature", (draft) => { draft.signature = "z".repeat(128); }],
      ["public key that is not a PEM", (draft) => { draft.publicKey = "not-a-pem"; }],
    ];
    for (const [name, mutate] of cases) {
      expect(parseSignedReceipt(mutated(mutate)), name).toBeUndefined();
      expect(parseSignedReceiptJson(JSON.stringify(mutated(mutate))), name).toBeUndefined();
    }
  });

  it("verifies a pasted receipt and fails closed when a pasted field is tampered with", async () => {
    const pasted = parseSignedReceiptJson(JSON.stringify(signed));
    if (pasted === undefined) throw new Error("demo receipt did not parse");
    expect(await verifySignedReceipt(pasted)).toEqual({ valid: true, reason: "signature_valid" });

    const tampered = parseSignedReceiptJson(
      JSON.stringify(mutated((draft) => { receiptOf(draft).payloadHash = "0".repeat(64); })),
    );
    if (tampered === undefined) throw new Error("tampered receipt did not parse");
    expect((await verifySignedReceipt(tampered)).valid).toBe(false);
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
