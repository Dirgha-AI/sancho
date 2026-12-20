import { CaseRecord } from "@sancho/core";
import { describe, expect, it } from "vitest";
import {
  applyDictationToFact,
  applyDictationToPrescription,
  beginDictation,
  confirmDictation,
  createBrowserDictationProvider,
  dictationApplyWithinBudget,
  receiveDictation,
  rejectDictation,
  type DictationSession,
  type DictationTarget,
} from "./dictation";
import { approvalState, type DraftFieldName, type PrescriptionDraft } from "./prescription";

const FACT_ID = "20000000-0000-4000-8000-000000000001";
const ACTOR = { clinicianId: "00000000-0000-4000-8000-000000000007", now: "2026-12-19T12:00:00.000Z" };

const field = (value: string) => ({ value, source: "typed" as const, confirmed: true });

function draft(): PrescriptionDraft {
  return {
    caseId: "10000000-0000-4000-8000-000000000001",
    languageTag: "en",
    fields: {
      medicineName: field("Paracetamol"),
      strength: field("500 mg"),
      dose: field("1 tablet"),
      frequency: field("twice a day"),
      duration: field("5 days"),
      instructionText: field("Take after food with water"),
    },
    schedule: { timesOfDay: ["08:00", "20:00"], startDate: "2026-12-19", durationDays: 5 },
    instructionReview: "reviewed",
    acknowledgedUnreviewed: false,
  };
}

function record(): CaseRecord {
  return CaseRecord.parse({
    id: "10000000-0000-4000-8000-000000000001",
    createdAtISO: "2026-12-19T09:00:00.000Z",
    languageDetected: "en",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "text_only",
    facts: [
      {
        id: FACT_ID,
        key: "symptom",
        value: "cough",
        source: "patient_text",
        confirmed: false,
        language: "en",
        originalText: "cough",
        reviewStatus: "drafted",
        evidenceRef: {
          answerId: "30000000-0000-4000-8000-000000000001",
          sourceMessageId: "msg-synthetic-1",
        },
      },
    ],
    consents: [],
    answers: [],
    transcriptOriginal: "cough",
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "unclear",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  });
}

const prescriptionTarget = (name: DraftFieldName): DictationTarget => ({ kind: "prescription", field: name });
const factTarget: DictationTarget = { kind: "fact", factId: FACT_ID };

describe("clinician dictation state machine", () => {
  it("starts dictating and receives a final transcript as pending confirmation only", () => {
    const started = beginDictation(prescriptionTarget("dose"), 100);
    expect(started.status).toBe("dictating");
    const pending = receiveDictation(started, { text: "  2 tablets ", confidence: 0.92 }, 250);
    expect(pending.status).toBe("pending_confirm");
    expect(pending.text).toBe("2 tablets");
    // Not applied until explicitly confirmed.
    expect(applyDictationToPrescription(draft(), pending)).toEqual(draft());
  });

  it("repairs empty, non-final and low-confidence dictation instead of applying it", () => {
    const target = prescriptionTarget("medicineName");
    const empty = receiveDictation(beginDictation(target), { text: "   ", final: true });
    expect(empty).toMatchObject({ status: "repair", repairReason: "empty" });
    const nonFinal = receiveDictation(beginDictation(target), { text: "Ibuprofen", final: false });
    expect(nonFinal).toMatchObject({ status: "repair", repairReason: "empty" });
    const low = receiveDictation(beginDictation(target), { text: "Ibuprofen", confidence: 0.2, final: true });
    expect(low).toMatchObject({ status: "repair", repairReason: "low_confidence" });
    expect(applyDictationToPrescription(draft(), low)).toEqual(draft());
    expect(applyDictationToPrescription(draft(), empty)).toEqual(draft());
  });

  it("confirm applies prescription dictation as a confirmed dictated field", () => {
    const pending = receiveDictation(beginDictation(prescriptionTarget("dose")), { text: "2 tablets", confidence: 0.9 });
    const confirmed = confirmDictation(pending);
    expect(confirmed.status).toBe("confirmed");
    const applied = applyDictationToPrescription(draft(), confirmed);
    expect(applied.fields.dose).toEqual({ value: "2 tablets", source: "dictated", confirmed: true });
    expect(applied.fields.medicineName.value).toBe("Paracetamol");
    expect(approvalState(applied, []).unconfirmed).toEqual([]);
  });

  it("reject discards dictation and never mutates the prescription or fact", () => {
    const pending = receiveDictation(beginDictation(prescriptionTarget("dose")), { text: "2 tablets", confidence: 0.9 });
    const rejected = rejectDictation(pending);
    expect(rejected.status).toBe("rejected");
    expect(rejected.text).toBeUndefined();
    expect(applyDictationToPrescription(draft(), rejected)).toEqual(draft());
    expect(applyDictationToPrescription(draft(), pending)).toEqual(draft());

    const factPending = receiveDictation(beginDictation(factTarget), { text: "dry cough", confidence: 0.9 });
    const factRejected = rejectDictation(factPending);
    expect(applyDictationToFact(record(), factPending, ACTOR, () => "audit-1")).toEqual(record());
    expect(applyDictationToFact(record(), factRejected, ACTOR, () => "audit-1")).toEqual(record());
  });

  it("confirming a fact dictation writes an audited fact edit and preserves evidence", () => {
    const pending = receiveDictation(beginDictation(factTarget), { text: "dry cough for 3 days", confidence: 0.9 });
    const confirmed = confirmDictation(pending);
    const next = applyDictationToFact(record(), confirmed, ACTOR, () => "60000000-0000-4000-8000-000000000099");
    const fact = next.facts.find((item) => item.id === FACT_ID);
    expect(fact).toMatchObject({
      value: "cough",
      originalText: "cough",
      reviewStatus: "edited",
      confirmed: true,
      clinicianValue: "dry cough for 3 days",
    });
    expect(next.auditEvents).toHaveLength(1);
    expect(next.auditEvents[0]).toMatchObject({
      action: "fact_edited",
      actorType: "clinician",
      actorId: ACTOR.clinicianId,
      before: "cough",
      after: "dry cough for 3 days",
    });
  });

  it("cannot confirm a repair/unavailable session and cannot reject an already-confirmed one", () => {
    const repair: DictationSession = receiveDictation(beginDictation(factTarget), { text: "", final: true });
    expect(confirmDictation(repair)).toBe(repair);
    const confirmed = confirmDictation(receiveDictation(beginDictation(factTarget), { text: "fever", final: true }));
    expect(rejectDictation(confirmed)).toBe(confirmed);
  });

  it("keeps dictation apply inside the latency budget with a fake clock", () => {
    expect(dictationApplyWithinBudget(1000, 1250)).toBe(true);
    expect(dictationApplyWithinBudget(1000, 1251)).toBe(false);
    expect(dictationApplyWithinBudget(1000, 999)).toBe(false);
  });

  it("browser dictation provider is honestly unavailable outside a browser", () => {
    const provider = createBrowserDictationProvider("en-IN");
    expect(provider.availability()).toEqual({ available: false, reason: "no_speech_recognition" });
  });
});
