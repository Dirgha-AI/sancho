import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createAuditId, createCaseId, createConsentId, createUuidV4 } from "../src/case/ids.js";
import {
  ApprovedInstruction,
  AuditEvent,
  CaseRecord,
  ConsentRecord,
  OcrCandidate,
  Prescription,
  Reminder,
  ReportedFact,
} from "../src/case/schemas.js";

const SEED = 20241118;
const RUNS = 200;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Synthetic values only. Mixed scripts cover Devanagari, Tamil, Arabic and Latin.
const text = fc.constantFrom("Synthetic", "सिंथेटिक", "செயற்கை", "اختبار", "Hinglish test", "Sample 12 mg");
const uuid = fc.uuid({ version: 4 });
const instant = fc
  .date({ min: new Date("2020-01-01T00:00:00Z"), max: new Date("2030-01-01T00:00:00Z"), noInvalidDate: true })
  .map((date) => date.toISOString());
const sources = ["patient_audio", "patient_text", "caregiver", "ocr_candidate", "clinician", "tap"] as const;
const reviewStatuses = ["drafted", "confirmed", "edited", "rejected"] as const;

const rawFact = fc.record({
  id: uuid,
  key: text,
  value: fc.string(),
  source: fc.constantFrom(...sources),
  language: text,
  originalText: text,
  reviewStatus: fc.constantFrom(...reviewStatuses),
  clinicianValue: text,
  answerId: uuid,
  audioBlobId: fc.option(uuid, { nil: undefined }),
  packId: fc.option(fc.constantFrom("hi-Deva", "hi-Latn"), { nil: null }),
});

/** A fact that satisfies every amendment rule: consistent `confirmed`, evidence for speech, and an edited value. */
const fact = rawFact.map((value) => {
  const spoken = value.source === "patient_audio" || value.source === "patient_text";
  // A tap answer has no model pack; every other source keeps the pack id and state it was given.
  const packId = value.source === "tap" ? null : value.packId;
  return {
    id: value.id,
    key: value.key,
    value: value.value,
    source: value.source,
    language: value.language,
    originalText: value.originalText,
    reviewStatus: value.reviewStatus,
    confirmed: value.reviewStatus === "confirmed" || value.reviewStatus === "edited",
    packId,
    packReviewState: packId === null ? null : "machine_draft",
    ...(value.reviewStatus === "edited" ? { clinicianValue: value.clinicianValue } : {}),
    ...(spoken
      ? {
          evidenceRef: {
            answerId: value.answerId,
            ...(value.audioBlobId === undefined ? {} : { audioBlobId: value.audioBlobId }),
          },
        }
      : {}),
  };
});

const consent = fc.record({
  id: uuid,
  kind: fc.constantFrom("microphone", "camera", "cloud_processing"),
  granted: fc.boolean(),
  recordedAtISO: instant,
  language: text,
});

const prescription = fc.record({
  id: uuid,
  clinicianId: text,
  approvedAtISO: instant,
  medicineName: text,
  strength: text,
  dose: text,
  frequency: text,
  duration: fc.constantFrom("7 days", "until review"),
  schedule: fc.constant({ timesOfDay: ["08:00", "20:00"], startDate: "2026-11-18", durationDays: 7 }),
  patientLanguage: text,
  instructionText: text,
  instructionReview: fc.constant("reviewed" as const),
  acknowledgedUnreviewed: fc.constant(false),
});

const caseRecord = fc.record({
  id: uuid,
  createdAtISO: instant,
  languageDetected: fc.option(text, { nil: undefined }),
  languagesSpoken: fc.array(text, { maxLength: 3 }),
  scriptsObserved: fc.array(text, { maxLength: 3 }),
  capabilityAtCapture: fc.constantFrom("full_voice", "record_only", "text_only"),
  facts: fc.array(fact, { maxLength: 3 }),
  consents: fc.array(consent, { maxLength: 2 }),
  answers: fc.constant([]),
  originalAudioBlobId: fc.option(uuid, { nil: undefined }),
  transcriptOriginal: fc.option(fc.string(), { nil: undefined }),
  transcriptEnglish: fc.option(fc.string(), { nil: undefined }),
  translationStatus: fc.constantFrom("not_requested", "pending", "complete", "failed"),
  ocrCandidates: fc.constant([]),
  redFlagState: fc.constantFrom("not_screened", "negative_by_explicit_answer", "triggered", "unclear"),
  redFlagEvidence: fc.constant([]),
  clinicianStatus: fc.constantFrom("draft", "needs_review", "approved"),
  prescriptions: fc.array(prescription, { maxLength: 2 }),
  provenance: fc.constant([]),
  auditEvents: fc.constant([]),
});

/** Removes keys whose value is undefined, so the JSON round trip compares like with like. */
function withoutUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

describe("case schemas", () => {
  it("P3: a valid case survives a JSON round trip with deep equality", () => {
    fc.assert(
      fc.property(caseRecord, (value) => {
        const clean = withoutUndefined(value);
        const parsed = CaseRecord.parse(JSON.parse(JSON.stringify(clean)));
        expect(parsed).toEqual(clean);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P3: an unknown key is rejected on the case and on nested records", () => {
    fc.assert(
      fc.property(caseRecord, fc.stringMatching(/^zz[a-z]{1,8}$/), (value, extraKey) => {
        const clean = withoutUndefined(value);
        expect(CaseRecord.safeParse({ ...clean, [extraKey]: 1 }).success).toBe(false);
        const fixture = clean.facts[0];
        if (fixture !== undefined) {
          const nested = { ...clean, facts: [{ ...fixture, [extraKey]: 1 }] };
          expect(CaseRecord.safeParse(nested).success).toBe(false);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("requires original text for patient, caregiver and OCR sources but not for clinician facts", () => {
    const base = { id: createUuidV4(), key: "dose_note", value: "1", confirmed: false, language: "en", packId: null, packReviewState: null };
    for (const source of ["patient_audio", "patient_text", "caregiver", "ocr_candidate"] as const) {
      const evidence = source.startsWith("patient_") ? { evidenceRef: { answerId: createUuidV4() } } : {};
      expect(ReportedFact.safeParse({ ...base, source, ...evidence }).success).toBe(false);
      expect(ReportedFact.safeParse({ ...base, source, originalText: "x", ...evidence }).success).toBe(true);
    }
    expect(ReportedFact.safeParse({ ...base, source: "clinician" }).success).toBe(true);
  });

  it("F1: a fact states its language pack, or an explicit null that no pack produced it", () => {
    const spoken = {
      id: createUuidV4(),
      key: "fever_duration",
      value: "3 days",
      source: "patient_audio" as const,
      confirmed: false,
      language: "hi-Latn",
      originalText: "teen din",
      evidenceRef: { answerId: createUuidV4() },
    };
    // The pack id and its review state travel together: one without the other is refused.
    expect(ReportedFact.safeParse({ ...spoken, packId: "hi-Latn", packReviewState: null }).success).toBe(false);
    expect(ReportedFact.safeParse({ ...spoken, packId: null, packReviewState: "machine_draft" }).success).toBe(false);
    const parsed = ReportedFact.parse({ ...spoken, packId: "hi-Latn", packReviewState: "machine_draft" });
    expect(parsed.packId).toBe("hi-Latn");
    expect(parsed.packReviewState).toBe("machine_draft");

    // A tap answer is a button press, not a pack: it may not claim one, and null is written explicitly.
    const tap = { id: createUuidV4(), key: "q_chest_pain", value: "yes", source: "tap" as const, confirmed: false, language: "hi-Latn" };
    expect(ReportedFact.safeParse({ ...tap, packId: "hi-Latn", packReviewState: "machine_draft" }).success).toBe(false);
    expect(ReportedFact.parse({ ...tap, packId: null, packReviewState: null }).packId).toBeNull();

    // Omitting the field is a schema failure, never a silent null that reads like review.
    expect(ReportedFact.safeParse({ id: createUuidV4(), key: "dose_note", value: "1", source: "clinician", confirmed: false, language: "en" }).success).toBe(false);
  });

  it("requires v4 UUID IDs and rejects blank strings", () => {
    const fact = { id: "6f1c1f7e-7b1a-1c3e-9d2a-0b1c2d3e4f5a", key: "k", value: "v", source: "clinician", confirmed: false, language: "en", packId: null, packReviewState: null };
    expect(ReportedFact.safeParse(fact).success).toBe(false);
    expect(ReportedFact.safeParse({ ...fact, id: createUuidV4(), key: "   " }).success).toBe(false);
  });

  it("generates UUID v4 identifiers of the expected shape", () => {
    for (let index = 0; index < RUNS; index += 1) {
      for (const id of [createUuidV4(), createCaseId(), createConsentId(), createAuditId()]) {
        expect(id).toMatch(UUID_V4);
      }
    }
  });

  it("keeps consent and audit records free of free text", () => {
    const consentRecord = {
      id: createConsentId(),
      kind: "cloud_processing",
      granted: true,
      recordedAtISO: "2026-11-18T10:00:00.000Z",
      language: "hi",
    };
    expect(ConsentRecord.safeParse(consentRecord).success).toBe(true);
    const audit = {
      id: createAuditId(),
      atISO: "2026-11-18T10:00:00.000Z",
      actorType: "clinician",
      actorId: "clinician-synthetic-1",
      action: "prescription_approved",
      caseId: createCaseId(),
      metadata: { count: 1 },
    };
    expect(AuditEvent.safeParse(audit).success).toBe(true);
    expect(AuditEvent.safeParse({ ...audit, metadata: { note: "synthetic free text" } }).success).toBe(false);
  });

  it("keeps OCR candidates unconfirmed", () => {
    const candidate = {
      id: createUuidV4(),
      sourcePhotoBlobId: createUuidV4(),
      text: "Synthetic 500 mg",
      originalLanguage: "en",
      confirmed: false,
    };
    expect(OcrCandidate.safeParse(candidate).success).toBe(true);
    expect(OcrCandidate.safeParse({ ...candidate, confirmed: true }).success).toBe(false);
  });

  it("accepts a reviewed prescription and a machine draft only with clinician acknowledgement", () => {
    const base = {
      id: createUuidV4(),
      clinicianId: "clinician-synthetic-1",
      approvedAtISO: "2026-11-18T10:00:00.000Z",
      medicineName: "Synthetic Medicine A",
      strength: "500 mg",
      dose: "1 tablet",
      frequency: "twice a day",
      duration: "7 days",
      schedule: { timesOfDay: ["08:00", "20:00"], startDate: "2026-11-18", durationDays: 7 },
      patientLanguage: "en",
      instructionText: "Take one tablet twice a day.",
      acknowledgedUnreviewed: false,
    };
    expect(Prescription.safeParse({ ...base, instructionReview: "reviewed" }).success).toBe(true);
    expect(Prescription.safeParse({ ...base, instructionReview: "machine_draft" }).success).toBe(false);
    expect(
      Prescription.safeParse({ ...base, instructionReview: "machine_draft", acknowledgedUnreviewed: true }).success,
    ).toBe(true);
    expect(Prescription.safeParse({ ...base, instructionReview: "missing" }).success).toBe(false);
    const { id: prescriptionId, ...instructionFields } = base;
    expect(
      ApprovedInstruction.safeParse({ ...instructionFields, prescriptionId, instructionReview: "reviewed" }).success,
    ).toBe(true);
  });

  it("rejects a reminder whose text does not match the approved fields", () => {
    const reminder = {
      id: createUuidV4(),
      prescriptionId: createUuidV4(),
      language: "en",
      medicineName: "Synthetic Medicine A",
      strength: "500 mg",
      instructionText: "Take one tablet twice a day.",
      text: "Synthetic Medicine A\n500 mg\nTake one tablet twice a day.",
    };
    expect(Reminder.safeParse(reminder).success).toBe(true);
    expect(Reminder.safeParse({ ...reminder, text: "Synthetic Medicine A\n250 mg\nTake one tablet." }).success).toBe(false);
  });
});
