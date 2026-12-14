import { describe, expect, it } from "vitest";
import { compileBrief } from "../src/brief/brief.js";
import { hasLinkedEvidence, linkedEvidenceOf } from "../src/case/linked-evidence.js";
import { CaseRecord, ReportedFact } from "../src/case/schemas.js";
import { createUuidV4 } from "../src/case/ids.js";

const answerId = "30000000-0000-4000-8000-000000000001";
const audioBlobId = "50000000-0000-4000-8000-000000000001";
const factId = "20000000-0000-4000-8000-000000000001";

function patientFact(evidenceRef: unknown): Record<string, unknown> {
  return {
    id: factId,
    key: "symptom",
    value: "chest pain",
    source: "patient_audio",
    confirmed: false,
    language: "en",
    originalText: "chest pain",
    evidenceRef,
  };
}

describe("X6 linked evidence", () => {
  it("projects source message id and segment window from the evidence ref", () => {
    const fact = ReportedFact.parse(
      patientFact({
        answerId,
        sourceMessageId: "msg-synthetic-1",
        audioBlobId,
        audioStartMs: 1200,
        audioEndMs: 3400,
        span: { start: 0, end: 10, text: "chest pain" },
      }),
    );
    expect(linkedEvidenceOf(fact)).toEqual({
      sourceMessageId: "msg-synthetic-1",
      answerId,
      audioBlobId,
      segmentStartMs: 1200,
      segmentEndMs: 3400,
      span: { start: 0, end: 10, text: "chest pain" },
    });
    expect(hasLinkedEvidence(fact)).toBe(true);
  });

  it("falls back to the answer id when no source message id was recorded", () => {
    const fact = ReportedFact.parse(patientFact({ answerId }));
    expect(linkedEvidenceOf(fact)).toEqual({ sourceMessageId: answerId, answerId });
  });

  it("is undefined for a fact with no evidence link", () => {
    const fact = ReportedFact.parse({
      id: factId,
      key: "dose",
      value: "500 mg",
      source: "clinician",
      confirmed: true,
      reviewStatus: "confirmed",
      language: "en",
    });
    expect(linkedEvidenceOf(fact)).toBeUndefined();
    expect(hasLinkedEvidence(fact)).toBe(false);
  });

  it("rejects a blank source message id and an empty segment window", () => {
    expect(ReportedFact.safeParse(patientFact({ answerId, sourceMessageId: "   " })).success).toBe(false);
    expect(ReportedFact.safeParse(patientFact({ answerId, audioStartMs: 3400, audioEndMs: 1200 })).success).toBe(false);
    expect(ReportedFact.safeParse(patientFact({ answerId, audioStartMs: 1200, audioEndMs: 1200 })).success).toBe(false);
  });

  it("compileBrief carries linked evidence on reported facts (and never audio bytes)", () => {
    const record = CaseRecord.parse({
      id: createUuidV4(),
      createdAtISO: "2026-11-18T10:00:00.000Z",
      languagesSpoken: [],
      scriptsObserved: [],
      capabilityAtCapture: "full_voice",
      facts: [
        patientFact({
          answerId,
          sourceMessageId: "msg-synthetic-1",
          audioStartMs: 1200,
          audioEndMs: 3400,
          span: { start: 0, end: 10, text: "chest pain" },
        }),
      ],
      consents: [],
      answers: [],
      transcriptOriginal: "chest pain today",
      translationStatus: "not_requested",
      ocrCandidates: [],
      redFlagState: "unclear",
      redFlagEvidence: [],
      clinicianStatus: "draft",
      prescriptions: [],
      provenance: [],
      auditEvents: [],
    });
    const brief = compileBrief(record, []);
    expect(brief.reportedFacts[0]?.linkedEvidence).toEqual({
      sourceMessageId: "msg-synthetic-1",
      answerId,
      segmentStartMs: 1200,
      segmentEndMs: 3400,
      span: { start: 0, end: 10, text: "chest pain" },
    });
    expect(JSON.stringify(brief)).not.toContain("audioBase64");
  });
});
