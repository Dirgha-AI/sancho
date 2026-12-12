import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CATALOGS } from "@/i18n/catalogs";
import { SubstitutionCard } from "./CheckInScreen";
import { RAMESH_DEMO_CONTEXT } from "./fixture";
import { createInitialState, reduceCheckIn } from "./flow";
import {
  MockPharmacyPartner,
  PharmacyDraftRefusedError,
  PharmacyOrderNotFoundError,
  PharmacySubstitutionError,
} from "./partner";

const enTexts = (key: string): string => CATALOGS.get("en")?.[key]?.text ?? key;
const T0 = Date.parse("2026-12-13T10:00:00.000Z");

function fakeClock(start = T0) {
  let now = start;
  return { now: () => now, advance: (ms: number) => { now += ms; } };
}

describe("PH2 mock partner draft lifecycle", () => {
  it("creates a draft: partner-computed amount, plain ETA, expiry = clock + TTL", () => {
    const clock = fakeClock();
    const partner = new MockPharmacyPartner({ now: clock.now, ttlMs: 30 * 60 * 1000 });
    const draft = partner.createDraftOrder({
      items: [{ medId: "demo-med-sugar", label: "Sugar control dawai (demo)", qty: 2 }],
      addressId: "home",
    });
    expect(draft).toMatchObject({
      orderId: "mock-order-1",
      state: "draft",
      etaLabel: "kal subah tak",
      amountInr: 240,
      expiresAtISO: "2026-12-13T10:30:00.000Z",
      items: [{ medId: "demo-med-sugar", qty: 2, unitInr: 120, lineInr: 240 }],
    });
    expect(partner.getOrderStatus(draft.orderId).state).toBe("draft");
    expect(partner.cancelDraft(draft.orderId)).toEqual({ cancelled: true });
    expect(partner.getOrderStatus(draft.orderId).state).toBe("cancelled");
    expect(partner.cancelDraft(draft.orderId)).toEqual({ cancelled: false });
  });

  it("expiry: past TTL the draft is expired and cannot be cancelled/confirmed", () => {
    const clock = fakeClock();
    const partner = new MockPharmacyPartner({ now: clock.now, ttlMs: 1000 });
    const draft = partner.createDraftOrder({
      items: [{ medId: "demo-med-sugar", label: "x", qty: 1 }],
      addressId: "home",
    });
    clock.advance(1001);
    expect(partner.getOrderStatus(draft.orderId).state).toBe("expired");
    expect(partner.cancelDraft(draft.orderId)).toEqual({ cancelled: false });
  });

  it("amount tamper ignored: client amountInr never trusted", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = partner.createDraftOrder({
      items: [{ medId: "demo-med-sugar", label: "x", qty: 1 }],
      addressId: "home",
      amountInr: 1,
    });
    expect(draft.amountInr).toBe(120);
    const draft2 = partner.createDraftOrder({
      items: [{ medId: "demo-med-sugar", label: "x", qty: 1 }],
      addressId: "home",
      amountInr: 999999,
    });
    expect(draft2.amountInr).toBe(120);
  });

  it("availability check per item", () => {
    const partner = new MockPharmacyPartner();
    expect(partner.checkAvailability("demo-med-sugar")).toMatchObject({ medId: "demo-med-sugar", available: true });
    expect(partner.checkAvailability("demo-med-daily")).toMatchObject({
      medId: "demo-med-daily", available: false, substitute: { priceInr: 75 },
    });
    expect(partner.checkAvailability("demo-med-gone").available).toBe(false);
    expect(partner.checkAvailability("nope")).toEqual({ medId: "nope", available: false });
  });

  it("unknown order ids throw the typed not-found (status + cancel)", () => {
    const partner = new MockPharmacyPartner();
    expect(() => partner.getOrderStatus("mock-order-99")).toThrow(PharmacyOrderNotFoundError);
    expect(() => partner.cancelDraft("mock-order-99")).toThrow(PharmacyOrderNotFoundError);
  });
});

describe("PH2 typed refusals — nothing drafted, nothing sent", () => {
  it("unavailable item with no substitute: typed refusal, no order created", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    let caught: unknown;
    try {
      partner.createDraftOrder({ items: [{ medId: "demo-med-gone", label: "x", qty: 1 }], addressId: "home" });
    } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(PharmacyDraftRefusedError);
    expect(caught).toMatchObject({ code: "ITEM_UNAVAILABLE_NO_SUBSTITUTE", medId: "demo-med-gone" });
    // no draft consumed an id: the next successful draft is still mock-order-1
    const ok = partner.createDraftOrder({ items: [{ medId: "demo-med-sugar", label: "x", qty: 1 }], addressId: "home" });
    expect(ok.orderId).toBe("mock-order-1");
  });

  it("unknown / duplicate / bad-qty / empty items refused typed", () => {
    const partner = new MockPharmacyPartner();
    const code = (fn: () => unknown): string => {
      try { fn(); return "NO_THROW"; } catch (e) { return (e as PharmacyDraftRefusedError).code; }
    };
    expect(code(() => partner.createDraftOrder({ items: [], addressId: "home" }))).toBe("EMPTY_ITEMS");
    expect(code(() => partner.createDraftOrder({ items: [{ medId: "nope", label: "x", qty: 1 }], addressId: "home" }))).toBe("UNKNOWN_ITEM");
    expect(code(() => partner.createDraftOrder({
      items: [
        { medId: "demo-med-sugar", label: "x", qty: 1 },
        { medId: "demo-med-sugar", label: "x", qty: 1 },
      ], addressId: "home",
    }))).toBe("DUPLICATE_ITEM");
    expect(code(() => partner.createDraftOrder({ items: [{ medId: "demo-med-sugar", label: "x", qty: 0 }], addressId: "home" }))).toBe("BAD_QTY");
    expect(code(() => partner.createDraftOrder({ items: [{ medId: "demo-med-sugar", label: "x", qty: 1.5 }], addressId: "home" }))).toBe("BAD_QTY");
  });
});

describe("PH2 SUBSTITUTION BLOCK", () => {
  const dailyDraft = (partner: MockPharmacyPartner) =>
    partner.createDraftOrder({
      items: [{ medId: "demo-med-daily", label: "Roz wali dawai (demo)", qty: 1 }],
      addressId: "home",
    });

  it("unavailable-with-substitute → substitution_pending with proposal; nothing auto-applied", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = dailyDraft(partner);
    expect(draft.state).toBe("substitution_pending");
    expect(draft.substitutions).toEqual([{
      originalMedId: "demo-med-daily",
      substituteLabel: "Roz wali dawai, dusra brand (demo)",
      deltaInr: -5,
    }]);
    // not yet applied: original label/price/total still on the draft
    expect(draft.items).toEqual([{
      medId: "demo-med-daily", label: "Roz wali dawai (demo)", qty: 1, unitInr: 80, lineInr: 80,
    }]);
    expect(draft.amountInr).toBe(80);
    expect(partner.getOrderStatus(draft.orderId).items[0]?.substituted).toBeUndefined();
  });

  it("payment blocked while pending — flow reducer: OPEN_PAYMENT/PAY_DEMO are no-ops", () => {
    const ctx = RAMESH_DEMO_CONTEXT;
    let s = createInitialState(ctx, "pharmacy");
    expect(s.pharmacyState).toBe("draft");
    s = reduceCheckIn(s, { type: "SUBSTITUTION_PENDING" }, ctx);
    expect(s.pharmacyState).toBe("substitution_pending");
    const afterOpen = reduceCheckIn(s, { type: "OPEN_PAYMENT" }, ctx);
    expect(afterOpen).toEqual(s);
    const afterPay = reduceCheckIn(s, { type: "PAY_DEMO" }, ctx);
    expect(afterPay).toEqual(s);
  });

  it("accept path: substitute swapped at its price, total recomputed, back to draft", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = dailyDraft(partner);
    const next = partner.confirmSubstitution(draft.orderId, true);
    expect(next.state).toBe("draft");
    expect(next.amountInr).toBe(75); // 80 → 75 (delta −5 applied only now)
    expect(next.items[0]).toMatchObject({
      label: "Roz wali dawai, dusra brand (demo)", unitInr: 75, substituted: true,
    });
    // flow clinic-side: resolved returns to draft, payment sheet may open
    const ctx = RAMESH_DEMO_CONTEXT;
    let s = createInitialState(ctx, "pharmacy");
    s = reduceCheckIn(s, { type: "SUBSTITUTION_PENDING" }, ctx);
    s = reduceCheckIn(s, { type: "SUBSTITUTION_RESOLVED" }, ctx);
    expect(s.pharmacyState).toBe("draft");
    expect(reduceCheckIn(s, { type: "OPEN_PAYMENT" }, ctx).pharmacyState).toBe("payment");
  });

  it("reject one of two: item removed, total re-mirrored to the rest, draft proceeds", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = partner.createDraftOrder({
      items: [
        { medId: "demo-med-sugar", label: "Sugar control dawai (demo)", qty: 1 },
        { medId: "demo-med-daily", label: "Roz wali dawai (demo)", qty: 1 },
      ],
      addressId: "home",
    });
    expect(draft.state).toBe("substitution_pending");
    expect(draft.amountInr).toBe(200);
    const next = partner.confirmSubstitution(draft.orderId, false, "demo-med-daily");
    expect(next.state).toBe("draft");
    expect(next.amountInr).toBe(120);
    expect(next.items.map((i) => i.medId)).toEqual(["demo-med-sugar"]);
    expect(next.substitutions).toEqual([]);
  });

  it("reject-all cancels plainly (amount 0); double-confirm and non-pending confirm throw", () => {
    const partner = new MockPharmacyPartner({ now: fakeClock().now });
    const draft = dailyDraft(partner);
    const next = partner.confirmSubstitution(draft.orderId, false);
    expect(next).toMatchObject({ state: "cancelled", amountInr: 0, items: [] });
    expect(() => partner.confirmSubstitution(draft.orderId, true)).toThrow(PharmacySubstitutionError);
    const plain = partner.createDraftOrder({ items: [{ medId: "demo-med-sugar", label: "x", qty: 1 }], addressId: "home" });
    expect(() => partner.confirmSubstitution(plain.orderId, true)).toThrow(/no pending substitution/);
    // flow: cancelled via SUBSTITUTION_CANCELLED, Continue → consent still works
    const ctx = RAMESH_DEMO_CONTEXT;
    let s = createInitialState(ctx, "pharmacy");
    s = reduceCheckIn(s, { type: "SUBSTITUTION_PENDING" }, ctx);
    s = reduceCheckIn(s, { type: "SUBSTITUTION_CANCELLED" }, ctx);
    expect(s.pharmacyState).toBe("cancelled");
    expect(reduceCheckIn(s, { type: "PHARMACY_DONE" }, ctx).phase).toBe("consent");
  });

  it("SubstitutionCard renders plain words + Accept/Remove testids", () => {
    const markup = renderToStaticMarkup(
      <SubstitutionCard
        proposal={{ originalMedId: "demo-med-daily", substituteLabel: "Roz wali dawai, dusra brand (demo)", deltaInr: -5 }}
        originalLabel="Roz wali dawai (demo)"
        text={enTexts}
        onAccept={() => {}}
        onRemove={() => {}}
      />,
    );
    expect(markup).toContain('data-testid="substitution-card"');
    expect(markup).toContain('data-testid="substitution-accept"');
    expect(markup).toContain('data-testid="substitution-remove"');
    expect(markup).toContain("Roz wali dawai, dusra brand (demo)");
    expect(markup).toContain("-₹5");
    expect(markup).toContain(enTexts("checkin.pharmacy.substitutionAccept"));
  });
});
