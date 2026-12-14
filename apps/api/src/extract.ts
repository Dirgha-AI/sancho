import { ReportedFact } from "@sancho/core";
import type { RawCandidate } from "./providers/types.js";

/** Sources a model may name. A model cannot create a clinician-entered fact. */
const MODEL_SOURCES: readonly string[] = ["patient_audio", "patient_text", "caregiver", "ocr_candidate"];

/** Sources that come from patient speech or text, so each fact needs an `evidenceRef` (amendment A2). */
const EVIDENCE_SOURCES: readonly string[] = ["patient_audio", "patient_text"];

/**
 * Keys a model may never use for a fact, after lower-casing and removing separators. Red-flag state comes only from
 * the deterministic rules in core, so a model cannot name it. Core also rejects urgency, diagnosis and triage.
 */
const BLOCKED_KEYS: ReadonlySet<string> = new Set(["urgency", "diagnosis", "triage", "redflag"]);

export interface ExtractResult {
  readonly facts: readonly ReportedFact[];
  readonly meta: { readonly received: number; readonly dropped: number };
}

export interface ExtractInput {
  readonly transcript: string;
  readonly language: string;
  readonly candidates: readonly RawCandidate[];
  readonly newId: () => string;
  /** The answer the transcript belongs to. Patient-sourced facts cannot be kept without it. */
  readonly answerId?: string;
  /** Source message the transcript segment came from (X6 linked evidence), when the caller knows it. */
  readonly sourceMessageId?: string;
  /** Segment window in the source audio/measurement, in ms (X6). Stored as the evidence audio range. */
  readonly segmentStartMs?: number;
  readonly segmentEndMs?: number;
}

function normaliseKey(key: string): string {
  return key.toLowerCase().replace(/[\s_-]/g, "");
}

/**
 * Builds one fact from one candidate, or returns undefined when the candidate fails a check. The checks are: the
 * source is one a model may name, the key is not a blocked key, the span is a verbatim substring of the transcript,
 * and the result passes core's `ReportedFact` schema.
 */
function toFact(input: ExtractInput, candidate: RawCandidate): ReportedFact | undefined {
  if (!MODEL_SOURCES.includes(candidate.source) || BLOCKED_KEYS.has(normaliseKey(candidate.key))) {
    return undefined;
  }
  if (candidate.span.length === 0) {
    return undefined;
  }
  const start = input.transcript.indexOf(candidate.span);
  if (start < 0) {
    return undefined;
  }

  const evidenceRef =
    EVIDENCE_SOURCES.includes(candidate.source) && input.answerId !== undefined
      ? {
          answerId: input.answerId,
          ...(input.sourceMessageId === undefined ? {} : { sourceMessageId: input.sourceMessageId }),
          ...(input.segmentStartMs === undefined ? {} : { audioStartMs: input.segmentStartMs }),
          ...(input.segmentEndMs === undefined ? {} : { audioEndMs: input.segmentEndMs }),
          span: { start, end: start + candidate.span.length, text: candidate.span },
        }
      : undefined;

  // Only the named fields are copied, so any other property on the raw candidate never reaches the case.
  const parsed = ReportedFact.safeParse({
    id: input.newId(),
    key: candidate.key,
    value: candidate.value,
    source: candidate.source,
    confirmed: false,
    language: input.language,
    originalText: candidate.span,
    draftLabel: "AI-drafted",
    ...(evidenceRef === undefined ? {} : { evidenceRef }),
  });
  return parsed.success ? parsed.data : undefined;
}

/**
 * Turns model candidates into facts. Each kept fact is an unconfirmed draft. It keeps the verbatim span as its
 * original text, and patient-sourced facts keep an evidence link to the transcript. Candidates that fail a check are
 * dropped and counted. No red-flag state can come from here.
 */
export function toReportedFacts(input: ExtractInput): ExtractResult {
  const facts: ReportedFact[] = [];
  let dropped = 0;

  for (const candidate of input.candidates) {
    const fact = toFact(input, candidate);
    if (fact === undefined) {
      dropped += 1;
    } else {
      facts.push(fact);
    }
  }

  return { facts, meta: { received: input.candidates.length, dropped } };
}
