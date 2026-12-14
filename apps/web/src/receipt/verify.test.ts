import { afterEach, describe, expect, it, vi } from "vitest";
import demoReceipt from "./demo-receipt.json";
import {
  blake3Hex,
  canonicalise,
  parseSignedReceipt,
  parseSignedReceiptJson,
  payloadMatches,
  publicKeyBody,
  resolveReceiptTrust,
  verifySignedReceipt,
  type SignedReceipt,
} from "./verify";

afterEach(() => {
  vi.unstubAllEnvs();
});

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
  it("verifies the demo receipt with WebCrypto and no network (embedded TOFU in demo)", async () => {
    const result = await verifySignedReceipt(signed);
    expect(result).toEqual({ valid: true, reason: "signature_valid", trust: "embedded_tofu" });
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
    expect(await verifySignedReceipt(pasted)).toEqual({
      valid: true,
      reason: "signature_valid",
      trust: "embedded_tofu",
    });

    const tampered = parseSignedReceiptJson(
      JSON.stringify(mutated((draft) => { receiptOf(draft).payloadHash = "0".repeat(64); })),
    );
    if (tampered === undefined) throw new Error("tampered receipt did not parse");
    expect((await verifySignedReceipt(tampered)).valid).toBe(false);
  });
});

describe("receipt trust pinning (X15)", () => {
  const OTHER_PEM =
    "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n-----END PUBLIC KEY-----\n";

  it("pinned mode: the demo receipt verifies against its own pinned key, trust=pinned", async () => {
    expect(await verifySignedReceipt(signed, { pinnedPublicKey: signed.publicKey })).toEqual({
      valid: true,
      reason: "signature_valid",
      trust: "pinned",
    });
    // The pin spelled with literal \n escapes (env-var transport) still matches.
    const escaped = signed.publicKey.replaceAll("\n", "\\n");
    expect((await verifySignedReceipt(signed, { pinnedPublicKey: escaped })).valid).toBe(true);
  });

  it("pinned mode: a different pinned key refuses a self-consistent receipt", async () => {
    expect(await verifySignedReceipt(signed, { pinnedPublicKey: OTHER_PEM })).toEqual({
      valid: false,
      reason: "pinned_key_mismatch",
      trust: "pinned",
    });
    // A pin wins even in demo mode: no silent embedded fallback.
    expect((await verifySignedReceipt(signed, { pinnedPublicKey: OTHER_PEM, demoMode: true })).valid).toBe(false);
  });

  it("pinned mode fails closed on a malformed pin", async () => {
    expect(await verifySignedReceipt(signed, { pinnedPublicKey: "not-a-pem" })).toEqual({
      valid: false,
      reason: "pinned_key_invalid",
      trust: "pinned",
    });
  });

  it("live mode without a pin refuses every receipt (no embedded TOFU)", async () => {
    expect(await verifySignedReceipt(signed, { pinnedPublicKey: "", demoMode: false })).toEqual({
      valid: false,
      reason: "pinned_key_required",
      trust: "refused_unpinned_live",
    });
  });

  it("resolves trust from the build env when no option is given", () => {
    vi.stubEnv("VITE_DEMO_MODE", "false");
    vi.stubEnv("VITE_RECEIPT_PUBLIC_KEY_PEM", signed.publicKey);
    expect(resolveReceiptTrust().mode).toBe("pinned");
    vi.stubEnv("VITE_RECEIPT_PUBLIC_KEY_PEM", "");
    expect(resolveReceiptTrust().mode).toBe("refused_unpinned_live");
    vi.stubEnv("VITE_DEMO_MODE", "true");
    expect(resolveReceiptTrust().mode).toBe("embedded_tofu");
  });

  it("publicKeyBody extracts the DER body and rejects non-PEM text", () => {
    expect(publicKeyBody(signed.publicKey)).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(publicKeyBody("not-a-pem")).toBeUndefined();
    expect(publicKeyBody(signed.publicKey.replaceAll("\n", "\\n"))).toBe(publicKeyBody(signed.publicKey));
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
