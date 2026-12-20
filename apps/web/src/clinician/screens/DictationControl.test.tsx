import { CaseRecord } from "@sancho/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BriefPanel, PrescriptionForm } from "./ClinicianScreens";
import { DictationControl } from "./DictationControl";
import { beginDictation, receiveDictation, type DictationProvider, type DictationTarget } from "../model/dictation";
import type { CaseSource } from "../model/source";

const FACT_ID = "20000000-0000-4000-8000-000000000001";

const availableProvider: DictationProvider = {
  name: "fake",
  availability: () => ({ available: true }),
  transcribeOnce: async () => ({ text: "2 tablets", confidence: 0.9, final: true }),
};
const unavailableProvider: DictationProvider = {
  name: "fake",
  availability: () => ({ available: false, reason: "no_speech_recognition" }),
  transcribeOnce: async () => ({ text: "", final: true }),
};

function recordWithFact(): CaseRecord {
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

const source: CaseSource = {
  listNeedsReview: async () => [],
  get: async () => undefined,
  save: async () => undefined,
};

describe("clinician dictation UI", () => {
  it("adds a dictate control to every prescription field and fact row", () => {
    const form = renderToStaticMarkup(
      <PrescriptionForm record={recordWithFact()} source={source} onApproved={() => undefined} dictationProvider={availableProvider} />,
    );
    for (const field of ["medicineName", "strength", "dose", "frequency", "duration", "instructionText"]) {
      expect(form).toContain(`data-dictate-target="prescription:${field}"`);
    }
    expect(form).toContain("data-dictate");
    expect(form).not.toContain("data-dictation-pending");

    const brief = renderToStaticMarkup(
      <BriefPanel record={recordWithFact()} onRecordChange={() => undefined} />,
    );
    // Default browser provider has no SR in this SSR environment: honest unavailable note, no dead button.
    expect(brief).toContain("data-dictation-unavailable");
  });

  it("shows pending dictation text with confirm and reject before applying", () => {
    const target: DictationTarget = { kind: "prescription", field: "dose" };
    const pending = receiveDictation(beginDictation(target), { text: "2 tablets", confidence: 0.9, final: true });
    const html = renderToStaticMarkup(
      <DictationControl
        target={target}
        session={pending}
        label="Dose"
        providerAvailable
        onDictate={() => undefined}
        onConfirm={() => undefined}
        onReject={() => undefined}
      />,
    );
    expect(html).toContain('data-dictation-pending="true"');
    expect(html).toContain("2 tablets");
    expect(html).toContain('data-dictation-confirm');
    expect(html).toContain('data-dictation-reject');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Apply dictation");
    expect(html).toContain("Discard dictation");
    expect(html).not.toContain("data-dictation-applied");
  });

  it("shows a repair prompt for low-confidence dictation instead of applying it", () => {
    const target: DictationTarget = { kind: "fact", factId: FACT_ID };
    const repair = receiveDictation(beginDictation(target), { text: "fever", confidence: 0.1, final: true });
    const html = renderToStaticMarkup(
      <DictationControl
        target={target}
        session={repair}
        providerAvailable
        onDictate={() => undefined}
        onConfirm={() => undefined}
        onReject={() => undefined}
      />,
    );
    expect(html).toContain('data-dictation-repair="low_confidence"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-live="assertive"');
    expect(html).toContain('data-dictate');
    expect(html).not.toContain('data-dictation-pending');
  });

  it("reports dictation unavailable honestly when the provider is missing", () => {
    const html = renderToStaticMarkup(
      <DictationControl
        target={{ kind: "fact", factId: FACT_ID }}
        providerAvailable={false}
        onDictate={() => undefined}
      />,
    );
    expect(html).toContain('data-dictation-unavailable="true"');
    expect(html).toContain("Dictation is not available on this device.");
    expect(html).not.toContain("data-dictate");
    const form = renderToStaticMarkup(
      <PrescriptionForm record={recordWithFact()} source={source} onApproved={() => undefined} dictationProvider={unavailableProvider} />,
    );
    expect(form).toContain('data-dictation-unavailable="true"');
    expect(form).not.toContain("data-dictate");
  });

  it("marks applied dictation as a status announcement and honours reduced motion", () => {
    const target: DictationTarget = { kind: "prescription", field: "dose" };
    const pending = receiveDictation(beginDictation(target), { text: "2 tablets", final: true });
    const confirmed = { ...pending, status: "confirmed" as const };
    const html = renderToStaticMarkup(
      <DictationControl
        target={target}
        session={confirmed}
        providerAvailable
        reducedMotion
        onDictate={() => undefined}
      />,
    );
    expect(html).toContain('data-dictation-applied="true"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('data-reduced-motion="true"');
    expect(html).toContain("Dictation applied.");
  });
});
