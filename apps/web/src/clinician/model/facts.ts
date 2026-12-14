import { compileBrief, FactSource, linkedEvidenceOf, type AuditEvent, type CaseRecord, type OcrCandidate, type ReportedFact } from "@sancho/core";
import { z } from "zod";

export type FactChip = "audio" | "transcript" | "photo" | "caregiver" | "clinician";
export function chipFor(source: z.infer<typeof FactSource>): FactChip {
  switch (source) {
    case "patient_audio": return "audio";
    case "patient_text": return "transcript";
    case "ocr_candidate": return "photo";
    case "caregiver": return "caregiver";
    case "clinician": return "clinician";
  }
}

export function findTranscriptSpan(transcript: string, originalText: string): { start: number; end: number } | null {
  if (originalText.length === 0) return null;
  const start = transcript.toLocaleLowerCase().indexOf(originalText.toLocaleLowerCase());
  return start < 0 ? null : { start, end: start + originalText.length };
}

/**
 * X6 linked-evidence view of one fact: the source message id and segment window a clinician
 * can jump to. `hasLinkedSource` is false when the fact carries no evidence link at all.
 */
export function linkedEvidenceView(fact: ReportedFact): {
  readonly sourceMessageId?: string;
  readonly segmentStartMs?: number;
  readonly segmentEndMs?: number;
  readonly hasLinkedSource: boolean;
} {
  const linked = linkedEvidenceOf(fact);
  if (linked === undefined) return { hasLinkedSource: false };
  return {
    sourceMessageId: linked.sourceMessageId,
    ...(linked.segmentStartMs === undefined ? {} : { segmentStartMs: linked.segmentStartMs }),
    ...(linked.segmentEndMs === undefined ? {} : { segmentEndMs: linked.segmentEndMs }),
    hasLinkedSource: true,
  };
}

/** The transcript span a fact points at, or null when it cannot be located in this transcript. */
export function sourceSpanFor(record: CaseRecord, fact: ReportedFact): { readonly start: number; readonly end: number } | null {
  const span = fact.evidenceRef?.span;
  if (span !== undefined) return { start: span.start, end: span.end };
  const transcript = record.transcriptOriginal ?? "";
  return findTranscriptSpan(transcript, fact.originalText ?? "");
}

export interface TranscriptSegmentPart {
  readonly text: string;
  /** Fact this part is the source segment for, when this part is inside a fact span. */
  readonly factId?: string;
}

/**
 * Splits a transcript around fact spans for source highlighting (X6). Parts join back to the
 * transcript exactly. Spans are applied in start order; overlapping or out-of-range spans are
 * skipped so a malformed span can never duplicate or drop transcript text.
 */
export function transcriptSegments(
  transcript: string,
  spans: readonly { readonly factId: string; readonly start: number; readonly end: number }[],
): readonly TranscriptSegmentPart[] {
  if (transcript.length === 0) return [];
  const ordered = [...spans]
    .filter((span) => span.start >= 0 && span.end > span.start && span.end <= transcript.length)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const parts: TranscriptSegmentPart[] = [];
  let cursor = 0;
  for (const span of ordered) {
    if (span.start < cursor) continue;
    if (span.start > cursor) parts.push({ text: transcript.slice(cursor, span.start) });
    parts.push({ text: transcript.slice(span.start, span.end), factId: span.factId });
    cursor = span.end;
  }
  if (cursor < transcript.length) parts.push({ text: transcript.slice(cursor) });
  return parts;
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
