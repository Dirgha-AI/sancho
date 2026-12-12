import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CATALOGS } from "@/i18n/catalogs";
import { PaymentSheetMirror } from "./CheckInScreen";
import {
  MockPharmacyPartner,
  PaymentTransitionError,
  PaymentVerificationError,
  signMockPaymentCallback,
} from "./partner";
import { buildUpiIntent, inrAmountString, simulateAppReturn, triggerPaymentUi, UpiIntentError } from "./payment";

const enTexts = (key: string): string => CATALOGS.get("en")?.[key]?.text ?? key;
const T0 = Date.parse("2026-12-13T10:00:00.000Z");

function fakeClock(start = T0) {
  let now = start;
  return { now: () => now, advance: (ms: number) => { now += ms; } };
}

const sugarDraft = (partner: MockPharmacyPartner) =>
  partner.createDraftOrder({ items: [{ medId: "demo-med-sugar", label: "Sugar control dawai (demo)", qty: 1 }], addressId: "home" });

describe("PH3 buildUpiIntent encoding", () => {
  it("builds upi://pay with ordered, encoded params", () => {
    const url = buildUpiIntent({
      pa: "mockpharmacy@okmock", pn: "Mock Pharmacy (demo)", am: "120.00", cu: "INR", tr: "mock-order-1", tn: "Sancho demo order",
    });
    expect(url).toBe(
      "upi://pay?pa=mockpharmacy%40okmock&pn=Mock%20Pharmacy%20(demo)&am=120.00&cu=INR&tr=mock-order-1&tn=Sancho%20demo%20order",
    );
    const noNote = buildUpiIntent({ pa: "a.b@okbank", pn: "Shop", am: "1.00", cu: "INR", tr: "t1" });
    expect(noNote).toBe("upi://pay?pa=a.b%40okbank&pn=Shop&am=1.00&cu=INR&tr=t1");
  });

  it("inrAmountString formats positive integers only", () => {
    expect(inrAmountString(120)).toBe("120.00");
    expect(() => inrAmountString(0)).toThrow(UpiIntentError);
    expect(() => inrAmountString(12.5)).toThrow(UpiIntentError);
  });
});

describe("PH3 buildUpiIntent validation", () => {
  const base = { pa: "mockpharmacy@okmock", pn: "Shop", am: "10.00", cu: "INR", tr: "t1" };
  const code = (input: unknown): string => {
    try { buildUpiIntent(input as never); return "NO_THROW"; } catch (e) { return (e as UpiIntentError).code; }
  };

  it("amount formats: only positive two-decimal strings", () => {
    for (const am of ["100", "100.5", "100.500", "0.00", "-1.00", "abc", " 10.00", "10.00 ", "01.00", ""]) {
      expect(code({ ...base, am }), am).toBe("BAD_AMOUNT");
    }
    expect(code({ ...base, am: 100 })).toBe("BAD_AMOUNT");
    expect(code({ ...base, am: 100.0 })).toBe("BAD_AMOUNT");
    expect(code({ ...base, am: "0.01" })).toBe("NO_THROW");
    expect(code({ ...base, am: "999999.99" })).toBe("NO_THROW");
  });

  it("VPA rejects: missing @/handle, spaces, pin-like local parts", () => {
    for (const pa of ["no-at-sign", "user@", "@okbank", "a@okbank", "us er@okbank", "user@ok1bank", "user@@okbank", "", "user@ok_bank"]) {
      expect(code({ ...base, pa }), pa).toBe("BAD_PAYEE_VPA");
    }
    expect(code({ ...base, pa: "1234@okbank" })).toBe("NO_THROW"); // numeric handle is a valid VPA shape
  });

  it("param allowlist: pin/credential/extra params refused, currency INR only, bad ref/name refused", () => {
    expect(code({ ...base, pin: "1234" })).toBe("PARAM_NOT_ALLOWED");
    expect(code({ ...base, password: "x" })).toBe("PARAM_NOT_ALLOWED");
    expect(code({ ...base, foo: "bar" })).toBe("PARAM_NOT_ALLOWED");
    expect(code({ ...base, cu: "USD" })).toBe("BAD_CURRENCY");
    expect(code({ ...base, cu: "inr" })).toBe("BAD_CURRENCY");
    expect(code({ ...base, pn: "   " })).toBe("BAD_PAYEE_NAME");
    expect(code({ ...base, tr: "has space" })).toBe("BAD_REF");
    expect(code({ ...base, tr: "" })).toBe("BAD_REF");
    expect(code({ ...base, tn: "x".repeat(81) })).toBe("BAD_NOTE");
  });
});

describe("PH3 payment state machine", () => {
  it("draft → awaiting_payment ONLY via tap trigger; repeat tap idempotent", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = sugarDraft(partner);
    expect(partner.checkPaymentStatus(draft.orderId).state).toBe("draft");
    const awaiting = triggerPaymentUi(partner, draft.orderId, draft.amountInr);
    expect(awaiting.state).toBe("awaiting_payment");
    expect(triggerPaymentUi(partner, draft.orderId, draft.amountInr).state).toBe("awaiting_payment");
    expect(partner.getOrderStatus(draft.orderId).state).toBe("awaiting_payment");
  });

  it("stale mirror refuses: triggerPaymentUi amount mismatch begins nothing", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = sugarDraft(partner);
    let caught: unknown;
    try { triggerPaymentUi(partner, draft.orderId, 999); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(PaymentTransitionError);
    expect(caught).toMatchObject({ code: "MIRROR_MISMATCH" });
    expect(partner.checkPaymentStatus(draft.orderId).state).toBe("draft");
  });

  it("app return alone NEVER confirms (noteAppReturn + poll leave awaiting_payment)", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = sugarDraft(partner);
    partner.beginPayment(draft.orderId);
    expect(simulateAppReturn(partner, draft.orderId).state).toBe("awaiting_payment");
    expect(partner.checkPaymentStatus(draft.orderId).state).toBe("awaiting_payment");
    expect(partner.noteAppReturn(draft.orderId).state).toBe("awaiting_payment");
  });

  it("webhook success with valid signature confirms; amount must match exactly", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = sugarDraft(partner);
    partner.beginPayment(draft.orderId);
    const payload = { outcome: "success" as const, amountInr: 120, ref: "txn-1" };
    const confirmed = partner.verifyPaymentCallback(draft.orderId, payload, signMockPaymentCallback(draft.orderId, payload));
    expect(confirmed.state).toBe("confirmed");
    expect(partner.cancelDraft(draft.orderId)).toEqual({ cancelled: false });
  });

  it("tampered signature refused typed, state stays awaiting_payment; amount mismatch refused", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = sugarDraft(partner);
    partner.beginPayment(draft.orderId);
    const payload = { outcome: "success" as const, amountInr: 120, ref: "txn-1" };
    expect(() => partner.verifyPaymentCallback(draft.orderId, payload, "mock-sig:tampered"))
      .toThrow(expect.objectContaining({ code: "BAD_SIGNATURE" }));
    expect(partner.checkPaymentStatus(draft.orderId).state).toBe("awaiting_payment");
    const wrongAmount = { outcome: "success" as const, amountInr: 1, ref: "txn-1" };
    expect(() => partner.verifyPaymentCallback(draft.orderId, wrongAmount, signMockPaymentCallback(draft.orderId, wrongAmount)))
      .toThrow(expect.objectContaining({ code: "AMOUNT_MISMATCH" }));
    expect(partner.checkPaymentStatus(draft.orderId).state).toBe("awaiting_payment");
  });

  it("webhook cannot confirm a draft that never tapped (NOT_AWAITING_PAYMENT); failure → failed", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = sugarDraft(partner);
    const payload = { outcome: "success" as const, amountInr: 120, ref: "txn-1" };
    expect(() => partner.verifyPaymentCallback(draft.orderId, payload, signMockPaymentCallback(draft.orderId, payload)))
      .toThrow(expect.objectContaining({ code: "NOT_AWAITING_PAYMENT" }));
    partner.beginPayment(draft.orderId);
    const fail = { outcome: "failure" as const, amountInr: 120, ref: "txn-2" };
    expect(partner.verifyPaymentCallback(draft.orderId, fail, signMockPaymentCallback(draft.orderId, fail)).state).toBe("failed");
  });

  it("injected signature seam replaces the mock compare", () => {
    const partner = new MockPharmacyPartner({
      now: fakeClock().now,
      verifySignature: (_id, payload, sig) => sig === `real-ish:${payload.ref}`,
    });
    const draft = sugarDraft(partner);
    partner.beginPayment(draft.orderId);
    const payload = { outcome: "success" as const, amountInr: 120, ref: "r9" };
    expect(() => partner.verifyPaymentCallback(draft.orderId, payload, signMockPaymentCallback(draft.orderId, payload)))
      .toThrow(expect.objectContaining({ code: "BAD_SIGNATURE" }));
    expect(partner.verifyPaymentCallback(draft.orderId, payload, "real-ish:r9").state).toBe("confirmed");
  });

  it("expiry: awaiting_payment past TTL expires; begin/verify then refuse", () => {
    const clock = fakeClock();
    const partner = new MockPharmacyPartner({ now: clock.now, ttlMs: 1000 });
    const draft = sugarDraft(partner);
    partner.beginPayment(draft.orderId);
    clock.advance(1001);
    expect(partner.checkPaymentStatus(draft.orderId).state).toBe("expired");
    const payload = { outcome: "success" as const, amountInr: 120, ref: "txn-1" };
    expect(() => partner.beginPayment(draft.orderId)).toThrow(expect.objectContaining({ code: "EXPIRED" }));
    expect(() => partner.verifyPaymentCallback(draft.orderId, payload, signMockPaymentCallback(draft.orderId, payload)))
      .toThrow(expect.objectContaining({ code: "NOT_AWAITING_PAYMENT" }));
  });

  it("SUBSTITUTION GATE (PH2 preserved): pending orders cannot begin payment or COD", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = partner.createDraftOrder({ items: [{ medId: "demo-med-daily", label: "Roz wali dawai (demo)", qty: 1 }], addressId: "home" });
    expect(draft.state).toBe("substitution_pending");
    expect(() => partner.beginPayment(draft.orderId)).toThrow(expect.objectContaining({ code: "SUBSTITUTION_PENDING" }));
    expect(() => triggerPaymentUi(partner, draft.orderId, draft.amountInr)).toThrow(expect.objectContaining({ code: "SUBSTITUTION_PENDING" }));
    expect(() => partner.chooseCod(draft.orderId)).toThrow(expect.objectContaining({ code: "SUBSTITUTION_PENDING" }));
    expect(partner.checkPaymentStatus(draft.orderId).state).toBe("substitution_pending");
    // after patient accepts, the gate lifts
    partner.confirmSubstitution(draft.orderId, true);
    expect(partner.beginPayment(draft.orderId).state).toBe("awaiting_payment");
  });

  it("COD path: draft → confirmed_cod without intent; unsupported partner refuses typed", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = sugarDraft(partner);
    expect(draft.supportsCod).toBe(true);
    expect(partner.chooseCod(draft.orderId).state).toBe("confirmed_cod");
    expect(() => partner.beginPayment(draft.orderId)).toThrow(expect.objectContaining({ code: "ALREADY_TERMINAL" }));

    const noCod = new MockPharmacyPartner({ now: fakeClock().now, supportsCod: false });
    const d2 = sugarDraft(noCod);
    expect(d2.supportsCod).toBe(false);
    expect(() => noCod.chooseCod(d2.orderId)).toThrow(expect.objectContaining({ code: "COD_UNSUPPORTED" }));
    expect(noCod.checkPaymentStatus(d2.orderId).state).toBe("draft");
  });
});

describe("PH3 PaymentSheetMirror UI", () => {
  it("mirror shows items+payee+amount; COD toggle; intent link target _self; check-status button", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = sugarDraft(partner);
    const awaiting = partner.beginPayment(draft.orderId);
    const markup = renderToStaticMarkup(
      <PaymentSheetMirror
        draft={awaiting}
        text={enTexts}
        intentUrl="upi://pay?pa=mockpharmacy%40okmock&pn=Mock%20Pharmacy%20%28demo%29&am=120.00&cu=INR&tr=mock-order-1"
        codSelected={false}
        pendingNote
        failedNote={false}
        onToggleCod={() => {}}
        onPay={() => {}}
        onCheckStatus={() => {}}
      />,
    );
    expect(markup).toContain('data-testid="payment-mirror"');
    expect(markup).toContain("Sugar control dawai (demo)");
    expect(markup).toContain("Mock Pharmacy (demo)");
    expect(markup).toContain("₹120");
    expect(markup).toContain('data-testid="cod-toggle"');
    expect(markup).toContain('data-testid="upi-intent-link"');
    expect(markup).toContain('target="_self"');
    expect(markup).toContain("upi://pay?");
    expect(markup).toContain('data-testid="payment-check-status"');
    expect(markup).toContain("Maine payment kar diya");
    expect(markup).toContain('data-testid="payment-pending"');
  });
});
