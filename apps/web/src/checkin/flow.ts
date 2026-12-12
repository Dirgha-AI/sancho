import type { DemoMedication, PatientContext } from "./fixture";
import {
  FIXTURE_STOCK_AT_ISO,
  lowStockOffer,
  scheduleForMed,
  stockForMed,
  type MedStock,
} from "./stock";

/**
 * Warm check-in flow state machine (PR1, pure).
 *
 * Phases: background -> opening -> medCheck -> report -> booking ->
 * pharmacy (only when a low-stock medicine exists) -> consent -> done,
 * with `emergency` as an interrupt from any symptom-bearing phase.
 * The reducer never writes to the store — the screen effect layer does
 * that from the same events, so every transition is unit-testable.
 */

export type CheckInPhase =
  | "background"
  | "opening"
  | "medCheck"
  | "report"
  | "booking"
  | "pharmacy"
  | "consent"
  | "done"
  | "emergency";

export type MedAnswer = "taken" | "will_take" | "not_taken";
export type PharmacyState =
  | "none" | "draft" | "substitution_pending" | "payment" | "placed" | "cancelled";

export interface CheckInOptIns {
  readonly research: boolean;
  readonly secondOpinion: boolean;
  readonly family: boolean;
}

export interface CheckInState {
  readonly phase: CheckInPhase;
  readonly symptomText?: string;
  readonly anxious: boolean;
  readonly well: boolean;
  readonly medAnswer?: MedAnswer;
  readonly selectedSlotId?: string;
  readonly bookedSlotId?: string | null;
  readonly pharmacyState: PharmacyState;
  readonly optIns: CheckInOptIns;
  readonly emergencyReason?: string;
  /** PH1: patient-confirmed stock per med (seeded from the fixture baseline). */
  readonly medStocks: readonly MedStock[];
}

export type CheckInEvent =
  | { readonly type: "START" }
  | { readonly type: "SYMPTOM"; readonly text: string }
  | { readonly type: "MED_ANSWER"; readonly answer: MedAnswer }
  | { readonly type: "REPORT_DONE" }
  | { readonly type: "SELECT_SLOT"; readonly slotId: string }
  | { readonly type: "CONFIRM_BOOKING" }
  | { readonly type: "SKIP_BOOKING" }
  | { readonly type: "SUBSTITUTION_PENDING" }
  | { readonly type: "SUBSTITUTION_RESOLVED" }
  | { readonly type: "SUBSTITUTION_CANCELLED" }
  | { readonly type: "OPEN_PAYMENT" }
  | { readonly type: "PAY_DEMO" }
  | { readonly type: "CANCEL_PHARMACY" }
  | { readonly type: "PHARMACY_DONE" }
  | { readonly type: "STOCK_CONFIRMED"; readonly stock: MedStock }
  | { readonly type: "SET_OPTIN"; readonly key: keyof CheckInOptIns; readonly value: boolean }
  | { readonly type: "FINISH" }
  | { readonly type: "RESET" };

export function dueMedication(context: PatientContext): DemoMedication | undefined {
  return context.meds.find((med) => med.dueNow);
}

/**
 * PH1 pharmacy gate: the refill/pharmacy draft may appear only for an
 * APPROVED-prescription med whose (patient-confirmed) stock fires
 * lowStockOffer at the default 3-day threshold. Unapproved items are never
 * offered, however low their stock. `stocks` defaults to the fixture
 * baseline so existing callers/tests keep their behaviour.
 */
export function lowStockMedication(
  context: PatientContext,
  stocks?: readonly MedStock[],
): DemoMedication | undefined {
  const byId = new Map((stocks ?? context.meds.map((med) => stockForMed(med, FIXTURE_STOCK_AT_ISO))).map((s) => [s.medId, s]));
  return context.meds.find(
    (med) => med.approved && lowStockOffer(byId.get(med.id), scheduleForMed(med)) === "offer",
  );
}

export function withStockConfirmed(
  stocks: readonly MedStock[],
  stock: MedStock,
): readonly MedStock[] {
  const next = stocks.filter((s) => s.medId !== stock.medId);
  next.push(stock);
  return next;
}

function includesAny(text: string, phrases: readonly string[]): boolean {
  const lowered = text.toLowerCase();
  return phrases.some((phrase) => lowered.includes(phrase.toLowerCase()));
}

export function matchEmergencyKeyword(text: string, context: PatientContext): boolean {
  return includesAny(text, context.emergencyKeywords);
}

export function isWellText(text: string, context: PatientContext): boolean {
  return includesAny(text, context.wellPhrases);
}

export function isAnxiousText(text: string, context: PatientContext): boolean {
  return includesAny(text, context.anxiousKeywords);
}

export function createInitialState(
  context: PatientContext,
  initialPhase: CheckInPhase = "background",
): CheckInState {
  return {
    phase: initialPhase,
    anxious: false,
    well: false,
    bookedSlotId: null,
    pharmacyState: "none",
    optIns: { research: false, secondOpinion: false, family: false },
    medStocks: context.meds.map((med) => stockForMed(med, FIXTURE_STOCK_AT_ISO)),
    ...(initialPhase === "pharmacy" && lowStockMedication(context) !== undefined
      ? { pharmacyState: "draft" as PharmacyState }
      : {}),
  };
}

function afterBookingPhase(context: PatientContext, stocks: readonly MedStock[]): CheckInPhase {
  return lowStockMedication(context, stocks) !== undefined ? "pharmacy" : "consent";
}

export function reduceCheckIn(
  state: CheckInState,
  event: CheckInEvent,
  context: PatientContext,
): CheckInState {
  if (event.type === "RESET") {
    return createInitialState(context);
  }

  // Emergency interrupt: a symptom-bearing event in ANY active phase wins.
  if (event.type === "SYMPTOM" && matchEmergencyKeyword(event.text, context)) {
    if (state.phase === "done" || state.phase === "emergency") return state;
    return { ...state, phase: "emergency", symptomText: event.text, emergencyReason: event.text };
  }

  switch (event.type) {
    case "START":
      return state.phase === "background" ? { ...state, phase: "opening" } : state;

    case "SYMPTOM": {
      if (state.phase !== "opening") {
        // Later phases: record the updated words, keep the phase.
        return state.phase === "done" || state.phase === "emergency"
          ? state
          : { ...state, symptomText: event.text };
      }
      if (isWellText(event.text, context)) {
        return { ...state, phase: "done", symptomText: event.text, well: true };
      }
      const anxious = isAnxiousText(event.text, context);
      return {
        ...state,
        symptomText: event.text,
        anxious,
        phase: dueMedication(context) !== undefined ? "medCheck" : "report",
      };
    }

    case "MED_ANSWER":
      return state.phase === "medCheck" ? { ...state, medAnswer: event.answer, phase: "report" } : state;

    case "REPORT_DONE":
      return state.phase === "report" ? { ...state, phase: "booking" } : state;

    case "SELECT_SLOT":
      return state.phase === "booking" ? { ...state, selectedSlotId: event.slotId } : state;

    case "CONFIRM_BOOKING":
      // Mirror-confirm is required: no selected slot, no booking.
      if (state.phase !== "booking" || state.selectedSlotId === undefined) return state;
      return {
        ...state,
        bookedSlotId: state.selectedSlotId,
        pharmacyState: lowStockMedication(context, state.medStocks) !== undefined ? "draft" : state.pharmacyState,
        phase: afterBookingPhase(context, state.medStocks),
      };

    case "SKIP_BOOKING":
      if (state.phase !== "booking") return state;
      return {
        ...state,
        bookedSlotId: null,
        pharmacyState: lowStockMedication(context, state.medStocks) !== undefined ? "draft" : state.pharmacyState,
        phase: afterBookingPhase(context, state.medStocks),
      };

    case "SUBSTITUTION_PENDING":
      // PH2: partner reports an unavailable item with a proposed substitute.
      // From here OPEN_PAYMENT/PAY_DEMO below are unreachable (wrong states).
      return state.phase === "pharmacy" && state.pharmacyState === "draft"
        ? { ...state, pharmacyState: "substitution_pending" }
        : state;

    case "SUBSTITUTION_RESOLVED":
      // Patient accepted a substitute, or removed one item with others left:
      // the (re-mirrored) draft may proceed again.
      return state.phase === "pharmacy" && state.pharmacyState === "substitution_pending"
        ? { ...state, pharmacyState: "draft" }
        : state;

    case "SUBSTITUTION_CANCELLED":
      // All items rejected: plain cancelled state.
      return state.phase === "pharmacy" && state.pharmacyState === "substitution_pending"
        ? { ...state, pharmacyState: "cancelled" }
        : state;

    case "OPEN_PAYMENT":
      return state.phase === "pharmacy" && state.pharmacyState === "draft"
        ? { ...state, pharmacyState: "payment" }
        : state;

    case "PAY_DEMO":
      // Payment never happens straight from draft — the sheet must open first.
      return state.phase === "pharmacy" && state.pharmacyState === "payment"
        ? { ...state, pharmacyState: "placed" }
        : state;

    case "CANCEL_PHARMACY":
      return state.phase === "pharmacy" &&
        (state.pharmacyState === "draft" || state.pharmacyState === "payment" || state.pharmacyState === "substitution_pending")
        ? { ...state, pharmacyState: "cancelled" }
        : state;

    case "PHARMACY_DONE":
      return state.phase === "pharmacy" &&
        (state.pharmacyState === "placed" || state.pharmacyState === "cancelled")
        ? { ...state, phase: "consent" }
        : state;

    case "STOCK_CONFIRMED":
      // PH1: a stock confirmation (already actor-validated by confirmStock at
      // the screen/store layer) lands in medCheck, or harmlessly whenever the
      // session is active; it never moves the phase and never decrements.
      if (state.phase === "done" || state.phase === "emergency") return state;
      return { ...state, medStocks: withStockConfirmed(state.medStocks, event.stock) };

    case "SET_OPTIN":
      return { ...state, optIns: { ...state.optIns, [event.key]: event.value } };

    case "FINISH":
      return state.phase === "consent" ? { ...state, phase: "done" } : state;

    default:
      return state;
  }
}
