import { describe, expect, it } from "vitest";
import {
  HttpPharmacyPartner,
  PharmacyHttpError,
  PharmacyHttpTimeoutError,
  PharmacyPartnerConfigError,
  type FetchLike,
} from "./http-partner";
import { MockPharmacyPartner, type DraftOrder } from "./partner";
import { HmacPspAdapter, PspUnavailableError, buildSignedCallback, signHmacSha256Hex } from "./psp";
import { PaymentWebhookHandler, handleOrderStatusGet } from "./webhook";

const SECRET = "test-webhook-secret-do-not-use-in-prod";
const NOW = () => Date.parse("2026-12-13T10:00:00.000Z");

function setupPartner() {
  return new MockPharmacyPartner({ now: NOW });
}
function sugarDraft(partner: MockPharmacyPartner): DraftOrder {
  return partner.createDraftOrder({
    items: [{ medId: "demo-med-sugar", label: "Sugar control dawai (demo)", qty: 1 }],
    addressId: "home",
  });
}

describe("PH4 HmacPspAdapter", () => {
  it("createIntent delegates to the PH3 builder (trRef = orderId)", async () => {
    const psp = new HmacPspAdapter({ secret: SECRET });
    const intent = await psp.createIntent({
      orderId: "mock-order-1",
      amountInr: 120,
      payee: { pa: "mockpharmacy@okmock", pn: "Mock Pharmacy (demo)" },
    });
    expect(intent.trRef).toBe("mock-order-1");
    expect(intent.intentUrl).toContain("upi://pay?");
    expect(intent.intentUrl).toContain("am=120.00");
    expect(intent.intentUrl).toContain("tr=mock-order-1");
  });

  it("valid HMAC verifies and only then parses fields", async () => {
    const psp = new HmacPspAdapter({ secret: SECRET });
    const { rawBody, signatureHeader } = await buildSignedCallback(SECRET, {
      orderId: "mock-order-1", amountInr: 120, outcome: "success", ref: "txn-1",
    });
    const verified = await psp.verifyCallback(rawBody, signatureHeader);
    expect(verified).toEqual({ valid: true, orderId: "mock-order-1", amountInr: 120, status: "success", ref: "txn-1" });
  });

  it("invalid signature / tampered body / wrong secret all fail valid=false", async () => {
    const psp = new HmacPspAdapter({ secret: SECRET });
    const { rawBody, signatureHeader } = await buildSignedCallback(SECRET, {
      orderId: "mock-order-1", amountInr: 120, outcome: "success", ref: "txn-1",
    });
    expect((await psp.verifyCallback(rawBody, "00".repeat(32))).valid).toBe(false);
    expect((await psp.verifyCallback(rawBody.replace("120", "1"), signatureHeader)).valid).toBe(false);
    const wrongSecretSig = await signHmacSha256Hex("wrong-secret", rawBody);
    expect((await psp.verifyCallback(rawBody, wrongSecretSig)).valid).toBe(false);
    expect((await psp.verifyCallback(rawBody, "not-hex!")).valid).toBe(false);
    expect((await psp.verifyCallback(rawBody, "")).valid).toBe(false);
  });

  it("missing secret fail-closes typed (create + verify), never silently passes", async () => {
    const psp = new HmacPspAdapter({});
    expect(psp.configured).toBe(false);
    await expect(psp.createIntent({ orderId: "mock-order-1", amountInr: 1, payee: { pa: "a@okbank", pn: "X" } }))
      .rejects.toBeInstanceOf(PspUnavailableError);
    await expect(psp.verifyCallback("{}", "ab")).rejects.toBeInstanceOf(PspUnavailableError);
    const empty = new HmacPspAdapter({ secret: "" });
    await expect(empty.verifyCallback("{}", "ab")).rejects.toBeInstanceOf(PspUnavailableError);
  });
});

describe("PH4 webhook handler (POST /v1/pharmacy/payment-callback)", () => {
  it("valid callback confirms via the PH3 machine; duplicate callback is idempotent replay", async () => {
    const partner = setupPartner();
    const draft = sugarDraft(partner);
    partner.beginPayment(draft.orderId);
    const handler = new PaymentWebhookHandler({ partner, psp: new HmacPspAdapter({ secret: SECRET }) });
    const cb = await buildSignedCallback(SECRET, { orderId: draft.orderId, amountInr: 120, outcome: "success", ref: "txn-1" });
    const first = await handler.handlePost(cb);
    expect(first).toEqual({ status: 200, body: { ok: true, orderId: draft.orderId, state: "confirmed" } });
    const dup = await handler.handlePost(cb);
    expect(dup.status).toBe(200);
    expect(dup.body.duplicate).toBe(true);
    expect(dup.body.state).toBe("confirmed");
    expect(partner.checkPaymentStatus(draft.orderId).state).toBe("confirmed");
  });

  it("bad signature → generic 401 (no detail), state untouched", async () => {
    const partner = setupPartner();
    const draft = sugarDraft(partner);
    partner.beginPayment(draft.orderId);
    const handler = new PaymentWebhookHandler({ partner, psp: new HmacPspAdapter({ secret: SECRET }) });
    const cb = await buildSignedCallback(SECRET, { orderId: draft.orderId, amountInr: 120, outcome: "success", ref: "txn-1" });
    const res = await handler.handlePost({ rawBody: cb.rawBody, signatureHeader: "ff".repeat(32) });
    expect(res).toEqual({ status: 401, body: { error: "invalid_signature" } });
    expect(partner.checkPaymentStatus(draft.orderId).state).toBe("awaiting_payment");
  });

  it("unknown order → generic 404; missing PSP secret → 503 fail-closed", async () => {
    const partner = setupPartner();
    const handler = new PaymentWebhookHandler({ partner, psp: new HmacPspAdapter({ secret: SECRET }) });
    const cb = await buildSignedCallback(SECRET, { orderId: "mock-order-99", amountInr: 120, outcome: "success", ref: "txn-9" });
    expect(await handler.handlePost(cb)).toEqual({ status: 404, body: { error: "not_found" } });

    const draft = sugarDraft(partner);
    partner.beginPayment(draft.orderId);
    const unconfigured = new PaymentWebhookHandler({ partner, psp: new HmacPspAdapter({}) });
    const cb2 = await buildSignedCallback(SECRET, { orderId: draft.orderId, amountInr: 120, outcome: "success", ref: "txn-1" });
    expect(await unconfigured.handlePost(cb2)).toEqual({ status: 503, body: { error: "psp_unavailable" } });
    expect(partner.checkPaymentStatus(draft.orderId).state).toBe("awaiting_payment");
  });

  it("amount mismatch (validly signed, wrong amount) → 409, stays awaiting_payment", async () => {
    const partner = setupPartner();
    const draft = sugarDraft(partner);
    partner.beginPayment(draft.orderId);
    const handler = new PaymentWebhookHandler({ partner, psp: new HmacPspAdapter({ secret: SECRET }) });
    const cb = await buildSignedCallback(SECRET, { orderId: draft.orderId, amountInr: 1, outcome: "success", ref: "txn-1" });
    const res = await handler.handlePost(cb);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("amount_mismatch");
    expect(partner.checkPaymentStatus(draft.orderId).state).toBe("awaiting_payment");
  });

  it("SUBSTITUTION GATE at webhook: pending order refused typed, stays blocked", async () => {
    const partner = setupPartner();
    const draft = partner.createDraftOrder({
      items: [{ medId: "demo-med-daily", label: "Roz wali dawai (demo)", qty: 1 }],
      addressId: "home",
    });
    expect(draft.state).toBe("substitution_pending");
    const handler = new PaymentWebhookHandler({ partner, psp: new HmacPspAdapter({ secret: SECRET }) });
    const cb = await buildSignedCallback(SECRET, { orderId: draft.orderId, amountInr: 80, outcome: "success", ref: "txn-1" });
    const res = await handler.handlePost(cb);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: "order_not_payable", code: "SUBSTITUTION_PENDING" });
    expect(partner.checkPaymentStatus(draft.orderId).state).toBe("substitution_pending");
  });

  it("app-return still never confirms: poll/status show awaiting until the webhook lands", async () => {
    const partner = setupPartner();
    const draft = sugarDraft(partner);
    partner.beginPayment(draft.orderId);
    expect(partner.noteAppReturn(draft.orderId).state).toBe("awaiting_payment");
    const status = handleOrderStatusGet(
      { partner, subjectForOrder: () => "patient-a" },
      "patient-a",
      draft.orderId,
    );
    expect(status.status).toBe(200);
    expect(status.body.state).toBe("awaiting_payment"); // honest pending, webhook-only confirm
    const handler = new PaymentWebhookHandler({ partner, psp: new HmacPspAdapter({ secret: SECRET }) });
    const cb = await buildSignedCallback(SECRET, { orderId: draft.orderId, amountInr: 120, outcome: "success", ref: "txn-1" });
    await handler.handlePost(cb);
    const after = handleOrderStatusGet({ partner, subjectForOrder: () => "patient-a" }, "patient-a", draft.orderId);
    expect(after.body.state).toBe("confirmed");
  });
});

describe("PH4 status endpoint subject binding", () => {
  it("cross-subject → generic 404; owner → 200 state; unknown order → 404", () => {
    const partner = setupPartner();
    const draft = sugarDraft(partner);
    const deps = { partner, subjectForOrder: (id: string) => (id === draft.orderId ? "patient-a" : undefined) };
    const intruder = handleOrderStatusGet(deps, "patient-b", draft.orderId);
    expect(intruder).toEqual({ status: 404, body: { error: "not_found" } });
    const owner = handleOrderStatusGet(deps, "patient-a", draft.orderId);
    expect(owner.status).toBe(200);
    expect(owner.body).toMatchObject({ orderId: draft.orderId, state: "draft", amountInr: 120 });
    expect(handleOrderStatusGet(deps, "patient-a", "mock-order-99").status).toBe(404);
  });
});

describe("PH4 HttpPharmacyPartner (injected fetch stub)", () => {
  const draftBody = {
    orderId: "srv-1", state: "draft", amountInr: 120, etaLabel: "kal subah tak",
    expiresAtISO: "2026-12-13T10:30:00.000Z",
    items: [{ medId: "demo-med-sugar", label: "Sugar control dawai (demo)", qty: 1, unitInr: 120, lineInr: 120 }],
  };

  it("missing baseUrl → typed config error (never hardcoded)", () => {
    expect(() => new HttpPharmacyPartner({ baseUrl: "", fetchImpl: async () => { throw new Error("unused"); } }))
      .toThrow(PharmacyPartnerConfigError);
  });

  it("stub success: createDraftOrder + substitution_pending pass through verbatim", async () => {
    const calls: { url: string; method?: string }[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, method: init?.method });
      return { ok: true, status: 200, json: async () => draftBody };
    };
    const http = new HttpPharmacyPartner({ baseUrl: "https://partner.example.test/v1/", fetchImpl });
    const draft = await http.createDraftOrder({ items: [{ medId: "demo-med-sugar", label: "x", qty: 1 }], addressId: "home" });
    expect(draft.orderId).toBe("srv-1");
    expect(calls[0]?.url).toBe("https://partner.example.test/v1/drafts");

    const pending: FetchLike = async () => ({
      ok: true, status: 200,
      json: async () => ({ ...draftBody, state: "substitution_pending", substitutions: [{ originalMedId: "demo-med-daily", substituteLabel: "dusra", deltaInr: -5 }] }),
    });
    const http2 = new HttpPharmacyPartner({ baseUrl: "https://partner.example.test", fetchImpl: pending });
    const d2 = await http2.createDraftOrder({ items: [{ medId: "demo-med-daily", label: "x", qty: 1 }], addressId: "home" });
    expect(d2.state).toBe("substitution_pending");
  });

  it("timeout: never-resolving fetch aborts into typed PharmacyHttpTimeoutError", async () => {
    const hanging: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const e = new Error("aborted");
          e.name = "AbortError";
          reject(e);
        });
      });
    const http = new HttpPharmacyPartner({ baseUrl: "https://partner.example.test", fetchImpl: hanging, timeoutMs: 25 });
    await expect(http.getOrderStatus("srv-1")).rejects.toBeInstanceOf(PharmacyHttpTimeoutError);
  });

  it("non-2xx surfaces typed PharmacyHttpError with status+code; malformed 200 → BAD_RESPONSE", async () => {
    const failing: FetchLike = async () => ({ ok: false, status: 409, json: async () => ({ code: "SUBSTITUTION_PENDING" }) });
    const http = new HttpPharmacyPartner({ baseUrl: "https://partner.example.test", fetchImpl: failing });
    await expect(http.beginPayment("srv-1")).rejects.toMatchObject({ code: "SUBSTITUTION_PENDING", status: 409 });
    const malformed: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({ nope: true }) });
    const http2 = new HttpPharmacyPartner({ baseUrl: "https://partner.example.test", fetchImpl: malformed });
    await expect(http2.getOrderStatus("srv-1")).rejects.toBeInstanceOf(PharmacyHttpError);
  });
});
