import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createAuditId, createCaseId, createUuidV4 } from "../src/case/ids.js";
import { AuditEvent, CaseRecord, ReportedFact } from "../src/case/schemas.js";
import { redact } from "../src/privacy/redact.js";

// Amendments A1 to A3 (WP02b task 10). Properties use synthetic text and UUIDs only.
const SEED = 20241118;
const RUNS = 200;

const uuid = fc.uuid({ version: 4 });
const text = fc.constantFrom("Synthetic 500 mg", "सिंथेटिक दवा", "செயற்கை", "Synthetic chest pain");
// Transcripts in several scripts, with a span chosen inside each one.
const transcript = fc.constantFrom(
  "मुझे सीने में दर्द है",
  "Synthetic chest pain today",
  "எனக்கு நெஞ்சு வலி",
  "اختبار نص عربي",
);

const span = fc.tuple(transcript, fc.nat(), fc.nat()).map(([value, a, b]) => {
  const start = a % (value.length + 1);
  const end = start + (b % (value.length - start + 1));
  return { transcript: value, start, end, text: value.slice(start, end) };
});

function caseWith(transcriptOriginal: string | undefined, facts: unknown[]): unknown {
  return {
    id: createCaseId(),
    createdAtISO: "2026-11-18T10:00:00.000Z",
    languagesSpoken: [],
    scriptsObserved: [],
    capabilityAtCapture: "full_voice",
    facts,
    consents: [],
    answers: [],
    ...(transcriptOriginal === undefined ? {} : { transcriptOriginal }),
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "unclear",
    redFlagEvidence: [],
    clinicianStatus: "draft",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  };
}

describe("A1: clinician review of facts", () => {
  it("P-A1: an edited fact keeps the model value unchanged and holds the clinician value", () => {
    fc.assert(
      fc.property(text, text, text, uuid, (value, clinicianValue, originalText, id) => {
        const parsed = ReportedFact.parse({
          id,
          key: "dose",
          value,
          source: "patient_text",
          confirmed: true,
          language: "en",
          originalText,
          reviewStatus: "edited",
          clinicianValue,
          packId: null,
          packReviewState: null,
          evidenceRef: { answerId: createUuidV4() },
        });
        expect(parsed.value).toBe(value);
        expect(parsed.clinicianValue).toBe(clinicianValue);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P-A1: an edited fact without a clinician value is rejected", () => {
    fc.assert(
      fc.property(text, uuid, (value, id) => {
        const result = ReportedFact.safeParse({
          id,
          key: "dose",
          value,
          source: "clinician",
          confirmed: true,
          language: "en",
          reviewStatus: "edited",
          packId: null,
          packReviewState: null,
        });
        expect(result.success).toBe(false);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P-A1: a new fact is drafted, and confirmed must match the review status", () => {
    fc.assert(
      fc.property(text, uuid, fc.constantFrom("drafted", "confirmed", "edited", "rejected"), (value, id, status) => {
        const base = { id, key: "dose", value, source: "clinician", language: "en", packId: null, packReviewState: null };
        const defaulted = ReportedFact.parse({ ...base, confirmed: false });
        expect(defaulted.reviewStatus).toBe("drafted");

        const confirmed = status === "confirmed" || status === "edited";
        const consistent = ReportedFact.safeParse({
          ...base,
          confirmed,
          reviewStatus: status,
          ...(status === "edited" ? { clinicianValue: value } : {}),
        });
        expect(consistent.success).toBe(true);
        const mismatched = ReportedFact.safeParse({
          ...base,
          confirmed: !confirmed,
          reviewStatus: status,
          ...(status === "edited" ? { clinicianValue: value } : {}),
        });
        expect(mismatched.success).toBe(false);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});

describe("A2: evidence for patient facts", () => {
  it("P-A2: a patient audio or text fact without evidence is rejected", () => {
    fc.assert(
      fc.property(text, uuid, fc.constantFrom("patient_audio", "patient_text"), (originalText, id, source) => {
        const fact = { id, key: "symptom", value: "x", source, confirmed: false, language: "en", originalText, packId: null, packReviewState: null };
        expect(ReportedFact.safeParse(fact).success).toBe(false);
        expect(ReportedFact.safeParse({ ...fact, evidenceRef: { answerId: createUuidV4() } }).success).toBe(true);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P-A2: a span whose text equals the transcript slice is accepted, and any other span is rejected", () => {
    fc.assert(
      fc.property(span, uuid, (sample, id) => {
        const fact = (spanText: string) => ({
          id,
          key: "symptom",
          value: "chest pain",
          source: "patient_audio",
          confirmed: false,
          language: "en",
          originalText: sample.transcript,
          packId: null,
          packReviewState: null,
          evidenceRef: {
            answerId: createUuidV4(),
            audioBlobId: createUuidV4(),
            span: { start: sample.start, end: sample.end, text: spanText },
          },
        });
        expect(CaseRecord.safeParse(caseWith(sample.transcript, [fact(sample.text)])).success).toBe(true);
        expect(CaseRecord.safeParse(caseWith(undefined, [fact(sample.text)])).success).toBe(false);
        const wrong = `${sample.text}#`;
        expect(CaseRecord.safeParse(caseWith(sample.transcript, [fact(wrong)])).success).toBe(false);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P-A2: a span whose start is after its end is rejected", () => {
    const fact = {
      id: createUuidV4(),
      key: "symptom",
      value: "x",
      source: "patient_text",
      confirmed: false,
      language: "en",
      originalText: "text",
      packId: null,
      packReviewState: null,
      evidenceRef: { answerId: createUuidV4(), span: { start: 3, end: 1, text: "" } },
    };
    expect(ReportedFact.safeParse(fact).success).toBe(false);
  });
});

describe("A3: audit events for fact changes", () => {
  it("P-A3: redact removes the before and after values and the clinician value, and keeps structure", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), text, (before, after, clinicianValue) => {
        const event = {
          id: createAuditId(),
          atISO: "2026-11-18T10:00:00.000Z",
          actorType: "clinician",
          actorId: "clinician-synthetic-1",
          action: "fact_edited",
          caseId: createCaseId(),
          factKey: "dose",
          before,
          after,
        };
        expect(AuditEvent.parse(event)).toEqual(event);
        const output = redact(event);
        expect(output.before).toBe("[redacted]");
        expect(output.after).toBe("[redacted]");
        expect(output.factKey).toBe("dose");
        expect(output.action).toBe("fact_edited");
        expect(event.before).toBe(before);

        const edited = redact({ key: "dose", clinicianValue, reviewStatus: "edited" });
        expect(edited.clinicianValue).toBe("[redacted]");
        expect(edited.reviewStatus).toBe("edited");
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P-A3: an audit event with an unknown key is still rejected", () => {
    const event = {
      id: createAuditId(),
      atISO: "2026-11-18T10:00:00.000Z",
      actorType: "clinician",
      actorId: "clinician-synthetic-1",
      action: "fact_edited",
      caseId: createCaseId(),
      note: "free text",
    };
    expect(AuditEvent.safeParse(event).success).toBe(false);
  });
});
