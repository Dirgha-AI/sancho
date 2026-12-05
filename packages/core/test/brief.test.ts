import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compileBrief, BriefSchema } from "../src/brief/brief.js";
import { createUuidV4 } from "../src/case/ids.js";
import { CaseRecord, type ReportedFact } from "../src/case/schemas.js";
import { bundledLanguagePacks, packForLanguage } from "../src/language/packs.js";
import { CoreValidationError } from "../src/errors.js";

const SEED = 20241118;
const RUNS = 200;
const FORBIDDEN_KEYS = ["assessment", "diagnosis", "plan", "diagnoses", "assessments", "plans"];
const SECTIONS = ["reportedFacts", "clinicianObservations", "evidence", "unknowns", "redFlags"];

const uuid = fc.uuid({ version: 4 });
const sources = ["patient_audio", "patient_text", "caregiver", "ocr_candidate", "clinician", "tap"] as const;
// Numbers, strengths, medicine names and mixed-script text, all synthetic.
const values = ["500 mg", "Synthetic Medicine A", "2 tablets", "7 days", "सीने में दर्द", "தமிழ் 1/2"];
const keys = ["symptom", "dose", "medicine_name", "strength", "duration"];
// Only hi-Deva and hi-Latn are bundled, so an English or Tamil fact has no pack and must say so.
const packIdFor: Readonly<Record<string, string | null>> = { en: null, hi: "hi-Deva", ta: null };

// Facts follow the amendment rules: speech sources carry evidence, and `confirmed` matches `reviewStatus`.
const fact = fc
  .record({
    id: uuid,
    key: fc.constantFrom(...keys),
    value: fc.constantFrom(...values),
    source: fc.constantFrom(...sources),
    reviewStatus: fc.constantFrom("drafted", "confirmed", "edited", "rejected"),
    language: fc.constantFrom("en", "hi", "ta"),
    originalText: fc.constantFrom(...values),
    answerId: uuid,
  })
  .map((value) => {
    const spoken = value.source === "patient_audio" || value.source === "patient_text";
    const packId = value.source === "tap" ? null : (packIdFor[value.language] ?? null);
    return {
      id: value.id,
      key: value.key,
      value: value.value,
      source: value.source,
      reviewStatus: value.reviewStatus,
      confirmed: value.reviewStatus === "confirmed" || value.reviewStatus === "edited",
      language: value.language,
      originalText: value.originalText,
      packId,
      packReviewState: packId === null ? null : "machine_draft",
      ...(value.reviewStatus === "edited" ? { clinicianValue: value.value } : {}),
      ...(spoken ? { evidenceRef: { answerId: value.answerId } } : {}),
    };
  });

function caseWith(facts: ReportedFact[], extra: Partial<CaseRecord> = {}): CaseRecord {
  return CaseRecord.parse({
    id: createUuidV4(),
    createdAtISO: "2026-11-18T10:00:00.000Z",
    languagesSpoken: [],
    scriptsObserved: [],
    capabilityAtCapture: "full_voice",
    facts,
    consents: [],
    answers: [],
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "unclear",
    redFlagEvidence: [],
    clinicianStatus: "draft",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
    ...extra,
  });
}

/** Collects every object key in a value, recursively. */
function allKeys(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(allKeys);
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, item]) => [key, ...allKeys(item)]);
  }
  return [];
}

describe("brief compiler", () => {
  it("returns exactly the five brief sections and passes the brief schema", () => {
    const brief = compileBrief(caseWith([]), ["symptom"]);
    expect(Object.keys(brief).sort()).toEqual([...SECTIONS].sort());
    expect(BriefSchema.safeParse(brief).success).toBe(true);
  });

  it("separates clinician observations from reported facts", () => {
    const clinicianFact = {
      id: createUuidV4(),
      key: "dose",
      value: "500 mg",
      source: "clinician" as const,
      confirmed: true,
      reviewStatus: "confirmed" as const,
      language: "en",
      packId: null,
      packReviewState: null,
    };
    const patientFact = {
      id: createUuidV4(),
      key: "symptom",
      value: "chest pain",
      source: "patient_audio" as const,
      confirmed: false,
      reviewStatus: "drafted" as const,
      language: "hi",
      originalText: "सीने में दर्द",
      packId: "hi-Deva",
      packReviewState: "machine_draft" as const,
      evidenceRef: { answerId: createUuidV4() },
    };
    const brief = compileBrief(caseWith([clinicianFact, patientFact]), []);
    expect(brief.clinicianObservations).toEqual([
      { id: clinicianFact.id, key: "dose", value: "500 mg", language: "en" },
    ]);
    expect(brief.reportedFacts).toEqual([
      {
        id: patientFact.id,
        key: "symptom",
        value: "chest pain",
        source: "patient_audio",
        confirmed: false,
        language: "hi",
        originalText: "सीने में दर्द",
        draftLabel: "AI-drafted",
        packId: "hi-Deva",
        packReviewState: "machine_draft",
      },
    ]);
  });

  it("lists required keys that have no fact as unknowns", () => {
    const known = {
      id: createUuidV4(),
      key: "dose",
      value: "1",
      source: "clinician" as const,
      confirmed: true,
      reviewStatus: "confirmed" as const,
      language: "en",
      packId: null,
      packReviewState: null,
    };
    const brief = compileBrief(caseWith([known]), ["dose", "duration", "medicine_name"]);
    expect(brief.unknowns).toEqual(["duration", "medicine_name"]);
  });

  it("F7: a required key whose only fact is blank stays an unknown", () => {
    const blank = {
      id: createUuidV4(),
      key: "dose",
      value: "   ",
      source: "clinician" as const,
      confirmed: true,
      reviewStatus: "confirmed" as const,
      language: "en",
      packId: null,
      packReviewState: null,
    };
    const brief = compileBrief(caseWith([blank]), ["dose"]);
    expect(brief.unknowns).toEqual(["dose"]);
  });

  it("keeps a translation only beside its original transcript", () => {
    const withBoth = compileBrief(
      caseWith([], { transcriptOriginal: "सीने में दर्द है", transcriptEnglish: "There is chest pain" }),
      [],
    );
    expect(withBoth.evidence.transcript).toEqual({
      original: "सीने में दर्द है",
      english: { text: "There is chest pain", draftLabel: "AI-drafted" },
    });
    const englishOnly = compileBrief(caseWith([], { transcriptEnglish: "There is chest pain" }), []);
    expect(englishOnly.evidence.transcript).toBeUndefined();
  });

  it("F11: the ASR transcript carries the AI-drafted label when the case has an asr step", () => {
    const brief = compileBrief(
      caseWith([], {
        transcriptOriginal: "सीने में दर्द है",
        provenance: [{ stage: "asr", provider: "synthetic-provider", model: "synthetic-model" }],
      }),
      [],
    );
    expect(brief.evidence.transcript).toEqual({ original: "सीने में दर्द है", draftLabel: "AI-drafted" });
  });

  it("shows OCR candidates as unconfirmed drafts", () => {
    const candidate = {
      id: createUuidV4(),
      sourcePhotoBlobId: createUuidV4(),
      text: "Synthetic Medicine A 500 mg",
      originalLanguage: "en",
      confirmed: false as const,
    };
    const brief = compileBrief(caseWith([], { ocrCandidates: [candidate] }), []);
    expect(brief.evidence.ocrCandidates).toEqual([{ ...candidate, draftLabel: "AI-drafted" }]);
  });
});

describe("F1: language-pack identity on every fact", () => {
  function bundled(language: string) {
    const pack = packForLanguage(bundledLanguagePacks, language);
    if (pack === undefined) throw new Error(`the bundled ${language} pack is missing`);
    return pack;
  }
  const latn = bundled("hi-Latn");

  function spokenFact(key: string, value: string) {
    return {
      id: createUuidV4(),
      key,
      value,
      source: "patient_audio" as const,
      confirmed: false,
      reviewStatus: "drafted" as const,
      language: "hi-Latn",
      originalText: value,
      packId: latn.packId,
      packReviewState: latn.reviewState,
      evidenceRef: { answerId: createUuidV4() },
    };
  }

  function tapFact(key: string, value: string) {
    return {
      id: createUuidV4(),
      key,
      value,
      source: "tap" as const,
      confirmed: false,
      reviewStatus: "drafted" as const,
      language: "hi-Latn",
      packId: null,
      packReviewState: null,
    };
  }

  it("names the pack and its machine-draft review state per fact on a Hinglish brief", () => {
    const brief = compileBrief(caseWith([spokenFact("fever_duration", "3 days")]), []);
    expect(latn.reviewState).toBe("machine_draft");
    expect(brief.reportedFacts).toHaveLength(1);
    expect(brief.reportedFacts[0]).toMatchObject({
      source: "patient_audio",
      packId: "hi-Latn",
      packReviewState: "machine_draft",
      draftLabel: "AI-drafted",
    });
  });

  it("gives a tap-derived fact an explicit null pack and the tap source, never a pack", () => {
    const brief = compileBrief(caseWith([tapFact("q_chest_pain", "yes")]), []);
    const [fact] = brief.reportedFacts;
    expect(fact).toMatchObject({ source: "tap", packId: null, packReviewState: null });
    expect(fact?.draftLabel).toBeUndefined();
    expect(Object.keys(fact ?? {})).toContain("packId");
    expect(BriefSchema.safeParse(brief).success).toBe(true);
  });

  it("shows a spoken fact and a tap fact correctly in one brief", () => {
    const brief = compileBrief(caseWith([spokenFact("fever_duration", "3 days"), tapFact("q_chest_pain", "no")]), []);
    const bySource = new Map(brief.reportedFacts.map((fact) => [fact.source, fact]));
    expect(bySource.get("patient_audio")).toMatchObject({ packId: "hi-Latn", packReviewState: "machine_draft" });
    expect(bySource.get("tap")).toMatchObject({ packId: null, packReviewState: null });
    expect(BriefSchema.safeParse(brief).success).toBe(true);
  });
});

describe("brief properties", () => {
  it("F6: a fact keyed as diagnosis, assessment or plan is rejected by the case schema and by the brief", () => {
    const base = caseWith([]);
    for (const key of ["diagnosis", "Assessment", "PLAN", "impression", "urgency", "triage"]) {
      const badFact = {
        id: createUuidV4(),
        key,
        value: "synthetic",
        source: "clinician",
        confirmed: true,
        reviewStatus: "confirmed",
        language: "en",
        packId: null,
        packReviewState: null,
      };
      const raw = { ...base, facts: [badFact] };
      expect(CaseRecord.safeParse(raw).success).toBe(false);
      expect(() => compileBrief(raw as CaseRecord, [])).toThrow(CoreValidationError);
    }
  });

  it("F6: a property over forbidden key names in any case rejects the fact", () => {
    const forbidden = ["assessment", "diagnosis", "diagnoses", "impression", "differential", "plan", "triage", "urgency"];
    fc.assert(
      fc.property(
        fc.constantFrom(...forbidden),
        fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
        (key, flips) => {
          const cased = [...key].map((char, index) => (flips[index] ? char.toUpperCase() : char)).join("");
          const badFact = {
            id: createUuidV4(),
            key: cased,
            value: "synthetic",
            source: "clinician",
            confirmed: true,
            reviewStatus: "confirmed",
            language: "en",
            packId: null,
            packReviewState: null,
          };
          expect(CaseRecord.safeParse({ ...caseWith([]), facts: [badFact] }).success).toBe(false);
        },
      ),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P7: no brief contains assessment, diagnosis or plan keys, and every model output is labelled", () => {
    fc.assert(
      fc.property(fc.array(fact, { maxLength: 4 }), fc.boolean(), (facts, withTranscript) => {
        const record = caseWith(facts as ReportedFact[], withTranscript ? { transcriptOriginal: "x", transcriptEnglish: "y" } : {});
        const brief = compileBrief(record, ["symptom"]);
        const keys = allKeys(brief);
        for (const forbidden of FORBIDDEN_KEYS) {
          expect(keys).not.toContain(forbidden);
        }
        for (const item of brief.reportedFacts) {
          // A tap answer is not model output, so it is the one source that carries no draft label.
          if (item.source === "tap") {
            expect(item.draftLabel).toBeUndefined();
          } else {
            expect(item.draftLabel).toBe("AI-drafted");
          }
        }
        if (brief.evidence.transcript?.english !== undefined) {
          expect(brief.evidence.transcript.english.draftLabel).toBe("AI-drafted");
        }
        expect(BriefSchema.safeParse(brief).success).toBe(true);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P7: every fact keeps its source, original text, and exact value", () => {
    fc.assert(
      fc.property(fc.array(fact, { maxLength: 4 }), (facts) => {
        const record = caseWith(facts as ReportedFact[]);
        const brief = compileBrief(record, []);
        const sourceFacts = record.facts.filter((item) => item.source !== "clinician");
        expect(brief.reportedFacts.map((item) => item.id)).toEqual(sourceFacts.map((item) => item.id));
        for (const [index, item] of brief.reportedFacts.entries()) {
          const original = sourceFacts[index];
          expect(item.value).toBe(original?.value);
          expect(item.originalText).toBe(original?.originalText);
          expect(item.source).toBe(original?.source);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P7: numbers, medicine names and strengths appear verbatim in the brief", () => {
    fc.assert(
      fc.property(fc.constantFrom(...values), (value) => {
        const record = caseWith([
          {
            id: createUuidV4(),
            key: "dose",
            value,
            source: "patient_text",
            confirmed: false,
            reviewStatus: "drafted" as const,
            language: "en",
            packId: null,
            packReviewState: null,
            originalText: value,
            evidenceRef: { answerId: createUuidV4() },
          },
        ]);
        const [item] = compileBrief(record, []).reportedFacts;
        expect(item?.value).toBe(value);
        expect(item?.originalText).toBe(value);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
