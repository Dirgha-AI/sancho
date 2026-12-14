import { z } from "zod";
import { NonEmpty, UuidV4 } from "./primitives.js";
import type { ReportedFact } from "./schemas.js";

/**
 * Linked evidence for one clinician fact (X6): where the fact's source segment lives.
 * Carries ids and a millisecond segment range only — never audio bytes or a media URL,
 * so linking a fact never stores audio by default.
 */
export const LinkedEvidence = z
  .strictObject({
    /** Source message id when recorded; otherwise the answer id the transcript came from. */
    sourceMessageId: NonEmpty,
    answerId: UuidV4.optional(),
    audioBlobId: UuidV4.optional(),
    /** Segment timestamp where available (the fact's audio range, when one was recorded). */
    segmentStartMs: z.int().min(0).optional(),
    segmentEndMs: z.int().min(0).optional(),
    span: z
      .strictObject({
        start: z.int().min(0),
        end: z.int().min(0),
        text: z.string(),
      })
      .refine((span) => span.start <= span.end, { message: "span start must not be after end", path: ["end"] })
      .optional(),
  })
  .superRefine((link, context) => {
    if (
      link.segmentStartMs !== undefined &&
      link.segmentEndMs !== undefined &&
      link.segmentEndMs <= link.segmentStartMs
    ) {
      context.addIssue({ code: "custom", message: "segment range must not be empty", path: ["segmentEndMs"] });
    }
  });
export type LinkedEvidence = z.infer<typeof LinkedEvidence>;

/** The linked-evidence projection of one fact, or undefined when the fact carries no evidence link. */
export function linkedEvidenceOf(fact: Pick<ReportedFact, "evidenceRef">): LinkedEvidence | undefined {
  const ref = fact.evidenceRef;
  if (ref === undefined) {
    return undefined;
  }
  return {
    sourceMessageId: ref.sourceMessageId ?? ref.answerId,
    answerId: ref.answerId,
    ...(ref.audioBlobId === undefined ? {} : { audioBlobId: ref.audioBlobId }),
    ...(ref.audioStartMs === undefined ? {} : { segmentStartMs: ref.audioStartMs }),
    ...(ref.audioEndMs === undefined ? {} : { segmentEndMs: ref.audioEndMs }),
    ...(ref.span === undefined ? {} : { span: { start: ref.span.start, end: ref.span.end, text: ref.span.text } }),
  };
}

/** True when the fact carries a linked source segment/message a clinician can jump to. */
export function hasLinkedEvidence(fact: Pick<ReportedFact, "evidenceRef">): boolean {
  return linkedEvidenceOf(fact) !== undefined;
}
