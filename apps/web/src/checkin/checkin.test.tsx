import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CATALOGS } from "@/i18n/catalogs";
import { CheckInScreen } from "./CheckInScreen";
import { RAMESH_DEMO_CONTEXT, fixtureDisplayTexts } from "./fixture";
import {
  createInitialState,
  matchEmergencyKeyword,
  reduceCheckIn,
  type CheckInState,
} from "./flow";
import { MemoryCheckInStore } from "./store";

const enTexts = (key: string): string => CATALOGS.get("en")?.[key]?.text ?? key;
const CTX = RAMESH_DEMO_CONTEXT;
const reduce = (state: CheckInState, event: Parameters<typeof reduceCheckIn>[1]) =>
  reduceCheckIn(state, event, CTX);

function atPhase(phase: Parameters<typeof createInitialState>[1]): CheckInState {
  return createInitialState(CTX, phase);
}

describe("check-in flow machine", () => {
  it("happy path: background -> opening -> medCheck -> report -> booking -> pharmacy -> consent -> done", () => {
    let s = atPhase("background");
    s = reduce(s, { type: "START" });
    expect(s.phase).toBe("opening");
    s = reduce(s, { type: "SYMPTOM", text: "Thoda bukhaar hai" });
    expect(s.phase).toBe("medCheck");
    s = reduce(s, { type: "MED_ANSWER", answer: "taken" });
    expect(s).toMatchObject({ phase: "report", medAnswer: "taken" });
    s = reduce(s, { type: "REPORT_DONE" });
    expect(s.phase).toBe("booking");
    s = reduce(s, { type: "SELECT_SLOT", slotId: "video" });
    s = reduce(s, { type: "CONFIRM_BOOKING" });
    expect(s).toMatchObject({ phase: "pharmacy", bookedSlotId: "video", pharmacyState: "draft" });
    s = reduce(s, { type: "OPEN_PAYMENT" });
    expect(s.pharmacyState).toBe("payment");
    s = reduce(s, { type: "PAY_DEMO" });
    expect(s.pharmacyState).toBe("placed");
    s = reduce(s, { type: "PHARMACY_DONE" });
    expect(s.phase).toBe("consent");
    s = reduce(s, { type: "FINISH" });
    expect(s.phase).toBe("done");
  });

  it("booking mirror is required: confirm without a selected slot is a no-op", () => {
    const s = atPhase("booking");
    const result = reduce(s, { type: "CONFIRM_BOOKING" });
    expect(result).toEqual(s);
    expect(result.bookedSlotId).toBeNull();
  });

  it("payment never happens straight from draft", () => {
    const s = atPhase("pharmacy");
    expect(s.pharmacyState).toBe("draft");
    const result = reduce(s, { type: "PAY_DEMO" });
    expect(result.pharmacyState).toBe("draft");
  });

  it("well path closes warm with no booking", () => {
    let s = reduce(atPhase("opening"), { type: "SYMPTOM", text: "Bilkul theek hoon" });
    expect(s).toMatchObject({ phase: "done", well: true, bookedSlotId: null });
  });

  it("anxious symptom flags de-escalation before findings", () => {
    const s = reduce(atPhase("opening"), { type: "SYMPTOM", text: "Mujhe bahut ghabrahat hai" });
    expect(s.anxious).toBe(true);
    expect(s.phase).toBe("medCheck");
  });

  it("emergency interrupt fires from medCheck and booking phases (hi + en keywords)", () => {
    const fromMed = reduce(atPhase("medCheck"), { type: "SYMPTOM", text: "I have chest pain" });
    expect(fromMed).toMatchObject({ phase: "emergency", emergencyReason: "I have chest pain" });
    const fromBooking = reduce(atPhase("booking"), { type: "SYMPTOM", text: "Seene mein dard hai" });
    expect(fromBooking.phase).toBe("emergency");
    expect(matchEmergencyKeyword("saans lene mein takleef ho rahi hai", CTX)).toBe(true);
    expect(matchEmergencyKeyword("thoda bukhaar hai", CTX)).toBe(false);
  });

  it("opt-ins default OFF and toggle independently", () => {
    let s = atPhase("consent");
    expect(s.optIns).toEqual({ research: false, secondOpinion: false, family: false });
    s = reduce(s, { type: "SET_OPTIN", key: "research", value: true });
    expect(s.optIns).toEqual({ research: true, secondOpinion: false, family: false });
    s = reduce(s, { type: "SET_OPTIN", key: "family", value: true });
    expect(s.optIns).toEqual({ research: true, secondOpinion: false, family: true });
  });
});

describe("check-in memory store", () => {
  it("records symptom, med-taken, escalation, booking, opt-ins, pharmacy events verbatim", () => {
    const store = new MemoryCheckInStore();
    store.logSymptom({ text: "Thoda bukhaar hai", atISO: "2026-12-13T10:00:00.000Z" });
    store.logMedStatus({ medId: "demo-med-sugar", status: "taken", atISO: "2026-12-13T10:01:00.000Z" });
    store.escalate({ reasonText: "chest pain", atISO: "2026-12-13T10:02:00.000Z" });
    store.bookDemo({ slotId: "video", atISO: "2026-12-13T10:03:00.000Z" });
    store.setOptIns({ optIns: { research: true, secondOpinion: false, family: false }, atISO: "2026-12-13T10:04:00.000Z" });
    store.recordPharmacyEvent({ kind: "placed_demo", atISO: "2026-12-13T10:05:00.000Z" });
    expect(store.symptoms).toEqual([{ text: "Thoda bukhaar hai", atISO: "2026-12-13T10:00:00.000Z" }]);
    expect(store.medStatuses).toEqual([{ medId: "demo-med-sugar", status: "taken", atISO: "2026-12-13T10:01:00.000Z" }]);
    expect(store.escalations).toHaveLength(1);
    expect(store.bookings).toEqual([{ slotId: "video", atISO: "2026-12-13T10:03:00.000Z" }]);
    expect(store.optInHistory[0]?.optIns.research).toBe(true);
    expect(store.pharmacyEvents).toEqual([{ kind: "placed_demo", atISO: "2026-12-13T10:05:00.000Z" }]);
  });
});

describe("synthetic fixture ban scan", () => {
  it("display strings contain no percent, jargon, or assertion words; levels are plain words", () => {
    const joined = fixtureDisplayTexts(CTX).join("\n").toLowerCase();
    for (const banned of ["%", "diagnosis", "treatment", "dose", "hypertension", "mg"]) {
      expect(joined).not.toContain(banned);
    }
    for (const finding of CTX.latestReport.findings) {
      expect(["kamzor", "theek"]).toContain(finding.levelLabel);
    }
    expect(joined).toContain("(demo)");
  });
});

describe("CheckInScreen renders per phase", () => {
  it("background: greeting + synthetic label + start, no clinical dump", () => {
    const markup = renderToStaticMarkup(<CheckInScreen text={enTexts} initialPhase="background" />);
    expect(markup).toContain("Radhe Radhe");
    expect(markup).toContain("SYNTHETIC DEMO DATA");
    expect(markup).toContain(">Begin<");
    expect(markup).not.toContain("Sugar control dawai");
  });

  it("opening: ask line, quick chips, voice-simulated stub, symptom input", () => {
    const markup = renderToStaticMarkup(<CheckInScreen text={enTexts} initialPhase="opening" />);
    expect(markup).toContain("How are you feeling right now?");
    expect(markup).toContain("Bilkul theek hoon");
    expect(markup).toContain("VOICE-SIMULATED");
    expect(markup).toContain('data-testid="symptom-input"');
    expect(markup).toContain("min-h-14");
  });

  it("medCheck: fixture instruction verbatim + three plain answer buttons", () => {
    const markup = renderToStaticMarkup(<CheckInScreen text={enTexts} initialPhase="medCheck" />);
    expect(markup).toContain("Khali pet wali dawai khaane ke baad lein");
    expect(markup).toContain("Hui hai");
    expect(markup).toContain("Abhi loonga");
    expect(markup).toContain("Nahi li");
  });

  it("report: first finding in plain words, no percent", () => {
    const markup = renderToStaticMarkup(<CheckInScreen text={enTexts} initialPhase="report" />);
    expect(markup).toContain("Sugar ki report kamzor hai");
    expect(markup).not.toContain("%");
  });

  it("booking: three big slot cards + doctor chip, no mirror until selected", () => {
    const markup = renderToStaticMarkup(<CheckInScreen text={enTexts} initialPhase="booking" />);
    expect(markup).toContain("Demo Doctor");
    expect(markup).toContain("Abhi turant clinic call (demo)");
    expect(markup).toContain("Aaj shaam 17:00 video par");
    expect(markup).toContain("Aaj clinic mein aayein");
    expect(markup).not.toContain('data-testid="booking-mirror"');
  });

  it("pharmacy: draft card with ETA/amount, payment sheet not auto-opened", () => {
    const markup = renderToStaticMarkup(<CheckInScreen text={enTexts} initialPhase="pharmacy" />);
    expect(markup).toContain("kal subah tak");
    expect(markup).toContain("Payment screen kholein");
    expect(markup).not.toContain("Demo - koi asli payment nahi hoga");
  });

  it("consent: three independent toggles, all OFF by default", () => {
    const markup = renderToStaticMarkup(<CheckInScreen text={enTexts} initialPhase="consent" />);
    expect(markup).toContain("Share my report for medical research, without private details?");
    expect(markup.split('aria-pressed="false"').length - 1).toBe(3);
    expect(markup).not.toContain('aria-pressed="true"');
  });

  it("emergency: tel:112 link present, never auto-dialled (plain anchor only)", () => {
    const markup = renderToStaticMarkup(<CheckInScreen text={enTexts} initialPhase="emergency" />);
    expect(markup).toContain('href="tel:112"');
    expect(markup).not.toContain("Sugar ki report");
  });
});
