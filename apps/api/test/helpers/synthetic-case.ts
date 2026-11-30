import { createCaseId, createConsentId, type CaseRecord } from "@sancho/core";

export function makeSyntheticCase(id = createCaseId()): CaseRecord {
  return {
    id,
    createdAtISO: "2026-11-18T10:00:00.000Z",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [{ id: createConsentId(), kind: "cloud_processing", granted: true, recordedAtISO: "2026-11-18T10:00:00.000Z", language: "en" }],
    answers: [],
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  };
}
