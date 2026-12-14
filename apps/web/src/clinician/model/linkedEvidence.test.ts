import { CaseRecord, type ReportedFact } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { linkedEvidenceView, sourceSpanFor, transcriptSegments } from "./facts";

const FACT_ID = "20000000-0000-4000-8000-000000000001";
const ANSWER_ID = "30000000-0000-4000-8000-000000000001";

const linkedFact: ReportedFact = {
  id: FACT_ID,
  key: "symptom",
  value: "chest pain",
  source: "patient_text",
  confirmed: false,
  language: "en",
  originalText: "chest pain",
  reviewStatus: "drafted",
  evidenceRef: {
    answerId: ANSWER_ID,
    sourceMessageId: "msg-synthetic-1",
    audioStartMs: 1200,
    audioEndMs: 3400,
    span: { start: 7, end: 17, text: "chest pain" },
  },
};

const unlinkedFact: ReportedFact = {
  id: "20000000-0000-4000-8000-000000000002",
  key: "caregiver_note",
  value: "mother reports fever",
  source: "caregiver",
  confirmed: false,
  language: "en",
  originalText: "fever",
  reviewStatus: "drafted",
};

function recordWith(facts: ReportedFact[], transcriptOriginal: string): CaseRecord {
  return CaseRecord.parse({
    id: "10000000-0000-4000-8000-000000000001",
    createdAtISO: "2026-11-18T12:00:00.000Z",
    languageDetected: "en",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "text_only",
    facts,
    consents: [],
    answers: [],
    transcriptOriginal,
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

describe("X6 linked evidence view", () => {
  it("exposes source message id and segment window for a linked fact", () => {
    expect(linkedEvidenceView(linkedFact)).toEqual({
      sourceMessageId: "msg-synthetic-1",
      segmentStartMs: 1200,
      segmentEndMs: 3400,
      hasLinkedSource: true,
    });
  });

  it("falls back to the answer id when no source message id was recorded", () => {
    const legacy: ReportedFact = { ...linkedFact, evidenceRef: { answerId: ANSWER_ID } };
    expect(linkedEvidenceView(legacy).sourceMessageId).toBe(ANSWER_ID);
    expect(linkedEvidenceView(legacy).hasLinkedSource).toBe(true);
  });

  it("reports no linked source for a fact without an evidence link", () => {
    expect(linkedEvidenceView(unlinkedFact)).toEqual({ hasLinkedSource: false });
  });
});

describe("X6 source span location", () => {
  it("prefers the recorded span", () => {
    const record = recordWith([linkedFact], "I have chest pain today");
    expect(sourceSpanFor(record, linkedFact)).toEqual({ start: 7, end: 17 });
  });

  it("locates the original text when no span was recorded", () => {
    const spanless: ReportedFact = { ...linkedFact, evidenceRef: { answerId: ANSWER_ID } };
    const record = recordWith([spanless], "I have chest pain today");
    expect(sourceSpanFor(record, spanless)).toEqual({ start: 7, end: 17 });
  });

  it("returns null when the text is not in the transcript", () => {
    const record = recordWith([unlinkedFact], "no matching words here");
    expect(sourceSpanFor(record, unlinkedFact)).toBeNull();
  });
});

describe("X6 transcript segments", () => {
  it("splits around a fact span and joins back to the transcript exactly", () => {
    const parts = transcriptSegments("I have chest pain today", [{ factId: FACT_ID, start: 7, end: 17 }]);
    expect(parts.map((part) => part.text).join("")).toBe("I have chest pain today");
    expect(parts).toEqual([
      { text: "I have " },
      { text: "chest pain", factId: FACT_ID },
      { text: " today" },
    ]);
  });

  it("skips overlapping and out-of-range spans without losing text", () => {
    const parts = transcriptSegments("abcdefghij", [
      { factId: "a", start: 2, end: 5 },
      { factId: "b", start: 4, end: 8 },
      { factId: "c", start: 8, end: 99 },
    ]);
    expect(parts.map((part) => part.text).join("")).toBe("abcdefghij");
    expect(parts.filter((part) => part.factId !== undefined)).toEqual([{ text: "cde", factId: "a" }]);
  });

  it("returns no parts for an empty transcript", () => {
    expect(transcriptSegments("", [{ factId: "a", start: 0, end: 1 }])).toEqual([]);
  });
});
