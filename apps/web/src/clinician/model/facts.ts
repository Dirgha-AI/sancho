import { compileBrief, FactSource, type AuditEvent, type CaseRecord, type OcrCandidate, type ReportedFact } from "@sancho/core";
import { z } from "zod";

export type FactChip = "audio" | "transcript" | "photo" | "caregiver" | "clinician" | "tap";
export function chipFor(source: z.infer<typeof FactSource>): FactChip {
  switch (source) {
    case "patient_audio": return "audio";
    case "patient_text": return "transcript";
    case "ocr_candidate": return "photo";
    case "caregiver": return "caregiver";
    case "clinician": return "clinician";
    case "tap": return "tap";
  }
}

export function findTranscriptSpan(transcript: string, originalText: string): { start: number; end: number } | null {
  if (originalText.length === 0) return null;
  const start = transcript.toLocaleLowerCase().indexOf(originalText.toLocaleLowerCase());
  return start < 0 ? null : { start, end: start + originalText.length };
}

export function factBrief(record: CaseRecord): ReturnType<typeof compileBrief> {
  return compileBrief(record, []);
}
export function ocrCandidateView(candidate: OcrCandidate) {
  return { ...candidate, label: "Unconfirmed, from photo" as const };
}

export type FactDecision =
  | { readonly kind: "confirm" }
  | { readonly kind: "reject" }
  | { readonly kind: "edit"; readonly value: string };

export function applyFactDecision(record: CaseRecord, factId: string, decision: FactDecision, actor: { clinicianId: string; now: string }, newAuditId: () => string): { record: CaseRecord; event: AuditEvent } {
  const fact = record.facts.find((candidate) => candidate.id === factId);
  if (fact === undefined) throw new Error("fact not found");
  const before = fact.clinicianValue ?? fact.value;
  const status = decision.kind === "confirm" ? "confirmed" : decision.kind === "reject" ? "rejected" : "edited";
  const after = decision.kind === "edit" ? decision.value : fact.value;
  const nextFact: ReportedFact = {
    ...fact,
    confirmed: status === "confirmed" || status === "edited",
    reviewStatus: status,
    ...(decision.kind === "edit" ? { clinicianValue: decision.value } : {}),
  };
  const event: AuditEvent = {
    id: newAuditId(), atISO: actor.now, actorType: "clinician", actorId: actor.clinicianId,
    action: `fact_${status}`, caseId: record.id, factKey: fact.key, before, after,
  };
  return { record: { ...record, facts: record.facts.map((item) => item.id === factId ? nextFact : item), auditEvents: [...record.auditEvents, event] }, event };
}
