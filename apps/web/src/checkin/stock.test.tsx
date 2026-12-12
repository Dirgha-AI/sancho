import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CATALOGS } from "@/i18n/catalogs";
import { CheckInScreen } from "./CheckInScreen";
import { RAMESH_DEMO_CONTEXT, type PatientContext } from "./fixture";
import { createInitialState, lowStockMedication, reduceCheckIn, type CheckInState } from "./flow";
import { MemoryCheckInStore } from "./store";
import {
  confirmStock,
  daysLeft,
  lowStockOffer,
  recordDoseTaken,
  scheduleForMed,
  stockForMed,
  type DoseSchedule,
  type MedStock,
} from "./stock";

const AT = "2026-12-13T10:00:00.000Z";
const enTexts = (key: string): string => CATALOGS.get("en")?.[key]?.text ?? key;
const stock = (medId: string, dosesRemaining: number): MedStock => ({
  medId, dosesRemaining, updatedAtISO: AT, source: "patient_confirmed",
});
const sched = (medId: string, dosesPerDay: number): DoseSchedule => ({ medId, dosesPerDay });

describe("PH1 daysLeft math", () => {
  it("exact days, partial day floors, zero, huge, negative clamps to zero", () => {
    expect(daysLeft(stock("m", 6), sched("m", 2))).toBe(3);
    expect(daysLeft(stock("m", 7), sched("m", 2))).toBe(3); // partial day floors
    expect(daysLeft(stock("m", 1), sched("m", 2))).toBe(0);
    expect(daysLeft(stock("m", 0), sched("m", 2))).toBe(0);
    expect(daysLeft(stock("m", 1_000_000), sched("m", 1))).toBe(1_000_000);
    expect(daysLeft(stock("m", -5), sched("m", 1))).toBe(0); // never negative
  });

  it("mismatched medId and invalid schedule throw", () => {
    expect(() => daysLeft(stock("a", 3), sched("b", 1))).toThrow(/mismatch/);
    expect(() => daysLeft(stock("a", 3), sched("a", 0))).toThrow(/dosesPerDay/);
    expect(() => daysLeft(stock("a", 3), sched("a", -1))).toThrow(/dosesPerDay/);
  });
});

describe("PH1 lowStockOffer thresholds", () => {
  it("boundary: daysLeft == threshold offers, threshold+1 does not (default 3)", () => {
    expect(lowStockOffer(stock("m", 3), sched("m", 1))).toBe("offer");
    expect(lowStockOffer(stock("m", 4), sched("m", 1))).toBe("none");
    expect(lowStockOffer(stock("m", 0), sched("m", 1))).toBe("offer");
    expect(lowStockOffer(stock("m", 14), sched("m", 2), 7)).toBe("offer");
    expect(lowStockOffer(stock("m", 16), sched("m", 2), 7)).toBe("none");
  });

  it("missing/mismatched/invalid records never offer; bad threshold throws", () => {
    expect(lowStockOffer(undefined, sched("m", 1))).toBe("none");
    expect(lowStockOffer(stock("m", 1), undefined)).toBe("none");
    expect(lowStockOffer(stock("a", 1), sched("b", 1))).toBe("none");
    expect(lowStockOffer(stock("m", 1), sched("m", 0))).toBe("none");
    expect(() => lowStockOffer(stock("m", 1), sched("m", 1), -1)).toThrow(/thresholdDays/);
  });
});

describe("PH1 confirmStock actor gating", () => {
  it("source derives from actor; explicit matching source accepted", () => {
    expect(confirmStock("m", 5, "patient", undefined, AT)).toEqual({
      medId: "m", dosesRemaining: 5, updatedAtISO: AT, source: "patient_confirmed",
    });
    expect(confirmStock("m", 5, "clinic", undefined, AT).source).toBe("clinic_record");
    expect(confirmStock("m", 5, "clinic", "clinic_record", AT).source).toBe("clinic_record");
    expect(confirmStock("m", 5, "patient", "patient_confirmed", AT).source).toBe("patient_confirmed");
  });

  it("patient actor attempting clinic_record is refused (and vice versa)", () => {
    expect(() => confirmStock("m", 5, "patient", "clinic_record", AT)).toThrow(/clinic_record.*requires the clinic actor/);
    expect(() => confirmStock("m", 5, "clinic", "patient_confirmed", AT)).toThrow(/patient_confirmed.*requires the patient actor/);
  });

  it("rejects negative and non-integer dose counts", () => {
    expect(() => confirmStock("m", -1, "patient", undefined, AT)).toThrow(/non-negative integer/);
    expect(() => confirmStock("m", 1.5, "patient", undefined, AT)).toThrow(/non-negative integer/);
  });
});

describe("PH1 recordDoseTaken (explicit tap only)", () => {
  it("decrements by one dosesPerDay chunk, clamps at zero, becomes patient_confirmed", () => {
    const before: MedStock = { medId: "m", dosesRemaining: 5, updatedAtISO: AT, source: "clinic_record" };
    const after = recordDoseTaken(before, sched("m", 2), "2026-12-13T11:00:00.000Z");
    expect(after).toEqual({ medId: "m", dosesRemaining: 3, updatedAtISO: "2026-12-13T11:00:00.000Z", source: "patient_confirmed" });
    expect(recordDoseTaken(stock("m", 1), sched("m", 2), AT).dosesRemaining).toBe(0);
    expect(before.dosesRemaining).toBe(5); // pure: input untouched
  });

  it("med-status answers never decrement stock (no auto-decrement path)", () => {
    const ctx = RAMESH_DEMO_CONTEXT;
    let s = createInitialState(ctx, "medCheck");
    const before = s.medStocks;
    s = reduceCheckIn(s, { type: "MED_ANSWER", answer: "taken" }, ctx);
    expect(s.medStocks).toEqual(before);
    s = reduceCheckIn(
      { ...createInitialState(ctx, "medCheck") },
      { type: "MED_ANSWER", answer: "not_taken" },
      ctx,
    );
    expect(s.medStocks).toEqual(before);
  });
});

describe("PH1 approval gate + flow wiring", () => {
  const sugar = RAMESH_DEMO_CONTEXT.meds[0]!;

  it("offer only approved+low: fixture sugar (approved, 2 days) offers; daily (12 days) does not", () => {
    expect(lowStockMedication(RAMESH_DEMO_CONTEXT)?.id).toBe("demo-med-sugar");
    expect(lowStockOffer(stockForMed(sugar, AT), scheduleForMed(sugar))).toBe("offer");
  });

  it("unapproved item never offered, however low the stock", () => {
    const ctx: PatientContext = {
      ...RAMESH_DEMO_CONTEXT,
      meds: RAMESH_DEMO_CONTEXT.meds.map((m) => (m.id === "demo-med-sugar" ? { ...m, approved: false } : m)),
    };
    expect(lowStockMedication(ctx)).toBeUndefined();
    // happy path reaches consent, never pharmacy
    let s: CheckInState = createInitialState(ctx, "background");
    s = reduceCheckIn(s, { type: "START" }, ctx);
    s = reduceCheckIn(s, { type: "SYMPTOM", text: "Thoda bukhaar hai" }, ctx);
    s = reduceCheckIn(s, { type: "MED_ANSWER", answer: "taken" }, ctx);
    s = reduceCheckIn(s, { type: "REPORT_DONE" }, ctx);
    s = reduceCheckIn(s, { type: "SELECT_SLOT", slotId: "video" }, ctx);
    s = reduceCheckIn(s, { type: "CONFIRM_BOOKING" }, ctx);
    expect(s).toMatchObject({ phase: "consent", pharmacyState: "none" });
  });

  it("patient-confirmed stock supersedes the fixture baseline in the flow", () => {
    const ctx = RAMESH_DEMO_CONTEXT;
    let s = createInitialState(ctx, "medCheck");
    s = reduceCheckIn(s, { type: "STOCK_CONFIRMED", stock: confirmStock("demo-med-sugar", 30, "patient", undefined, AT) }, ctx);
    expect(s.phase).toBe("medCheck"); // confirmation never moves the phase
    expect(lowStockMedication(ctx, s.medStocks)).toBeUndefined();
    // and a fresh low confirmation on the daily med re-arms the offer
    s = reduceCheckIn(s, { type: "STOCK_CONFIRMED", stock: confirmStock("demo-med-daily", 1, "patient", undefined, AT) }, ctx);
    expect(lowStockMedication(ctx, s.medStocks)?.id).toBe("demo-med-daily");
  });

  it("store persists the latest stock per med", () => {
    const store = new MemoryCheckInStore();
    store.setMedStock(confirmStock("m", 9, "patient", undefined, AT));
    store.setMedStock(confirmStock("m", 2, "patient", undefined, AT));
    expect(store.medStocks).toEqual([confirmStock("m", 2, "patient", undefined, AT)]);
  });

  it("medCheck screen renders the stock question + numeric chips (1/2/3/week/month)", () => {
    const markup = renderToStaticMarkup(<CheckInScreen text={enTexts} initialPhase="medCheck" />);
    expect(markup).toContain("Kitni dawai bachi hai?");
    for (const t of ["stock-chip-1", "stock-chip-2", "stock-chip-3", "stock-chip-7", "stock-chip-30"]) {
      expect(markup).toContain(`data-testid="${t}"`);
    }
    expect(markup).toContain("1 hafta");
    expect(markup).toContain("1 mahina");
  });
});
