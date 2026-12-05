import { z } from "zod";
import { CoreValidationError } from "../errors.js";
import { CaseRecord } from "../case/schemas.js";
import { AI_DRAFT_LABEL, FactSource, NonEmpty, UuidV4, isForbiddenFactKey } from "../case/primitives.js";
import { PackReviewState } from "../language/packs.js";
import { RedFlagEvidence, RedFlagState } from "../redflags/types.js";

const DraftLabel = z.literal(AI_DRAFT_LABEL);

/** A fact the model or a caregiver reported. It is always an AI-drafted item, except for a tap answer. */
export const BriefReportedFact = z
  .strictObject({
    id: UuidV4,
    key: NonEmpty.refine((key) => !isForbiddenFactKey(key), "fact key names clinical judgement"),
    value: z.string(),
    source: FactSource,
    confirmed: z.boolean(),
    language: NonEmpty,
    originalText: NonEmpty.optional(),
    draftLabel: DraftLabel.optional(),
    /**
     * The pack that produced the fact, or an explicit null. The key is always present so a brief says "no pack"
     * instead of saying nothing, which a reader could mistake for a reviewed fact.
     */
    packId: NonEmpty.nullable(),
    packReviewState: PackReviewState.nullable(),
  })
  .superRefine((fact, context) => {
    if (fact.source === "tap" && fact.draftLabel !== undefined) {
      context.addIssue({ code: "custom", message: "a tap answer is not model output", path: ["draftLabel"] });
    }
    if (fact.source !== "tap" && fact.draftLabel === undefined) {
      context.addIssue({ code: "custom", message: "reported facts carry the AI-drafted label", path: ["draftLabel"] });
    }
  });
export type BriefReportedFact = z.infer<typeof BriefReportedFact>;

/** A fact a clinician entered. It is not model output, so it carries no draft label. */
export const BriefClinicianObservation = z.strictObject({
  id: UuidV4,
  key: NonEmpty.refine((key) => !isForbiddenFactKey(key), "fact key names clinical judgement"),
  value: z.string(),
  language: NonEmpty,
  originalText: NonEmpty.optional(),
});
export type BriefClinicianObservation = z.infer<typeof BriefClinicianObservation>;

const BriefTranscript = z.strictObject({
  original: z.string(),
  /** Set when the original text came from speech recognition, which is model output. */
  draftLabel: DraftLabel.optional(),
  /** Present only beside the original text. A translation never appears without its source. */
  english: z.strictObject({ text: z.string(), draftLabel: DraftLabel }).optional(),
});

export const BriefOcrCandidate = z.strictObject({
  id: UuidV4,
  sourcePhotoBlobId: UuidV4,
  text: NonEmpty,
  originalLanguage: NonEmpty,
  confirmed: z.literal(false),
  draftLabel: DraftLabel,
});
export type BriefOcrCandidate = z.infer<typeof BriefOcrCandidate>;

export const BriefSchema = z.strictObject({
  reportedFacts: z.array(BriefReportedFact),
  clinicianObservations: z.array(BriefClinicianObservation),
  evidence: z.strictObject({
    audioBlobId: UuidV4.optional(),
    transcript: BriefTranscript.optional(),
    ocrCandidates: z.array(BriefOcrCandidate),
  }),
  unknowns: z.array(NonEmpty),
  redFlags: z.strictObject({
    state: RedFlagState,
    evidence: z.array(RedFlagEvidence),
  }),
});
export type Brief = z.infer<typeof BriefSchema>;

/**
 * Compiles the clinician brief from a case. The brief keeps facts separate from clinician observations, keeps each
 * translation beside its original, labels every model output as a draft, and lists required keys that have no fact.
 * It never adds assessment, diagnosis or plan sections.
 */
export function compileBrief(caseRecord: CaseRecord, requiredKeys: readonly string[]): Brief {
  const parsed = CaseRecord.safeParse(caseRecord);
  if (!parsed.success) {
    throw new CoreValidationError("Case record");
  }
  const record = parsed.data;

  const reportedFacts: BriefReportedFact[] = [];
  const clinicianObservations: BriefClinicianObservation[] = [];
  for (const fact of record.facts) {
    if (fact.source === "clinician") {
      clinicianObservations.push({
        id: fact.id,
        key: fact.key,
        value: fact.value,
        language: fact.language,
        ...(fact.originalText === undefined ? {} : { originalText: fact.originalText }),
      });
    } else {
      reportedFacts.push({
        id: fact.id,
        key: fact.key,
        value: fact.value,
        source: fact.source,
        confirmed: fact.confirmed,
        language: fact.language,
        ...(fact.originalText === undefined ? {} : { originalText: fact.originalText }),
        ...(fact.source === "tap" ? {} : { draftLabel: AI_DRAFT_LABEL }),
        packId: fact.packId,
        packReviewState: fact.packReviewState,
      });
    }
  }

  const knownKeys = new Set(record.facts.filter((fact) => fact.value.trim().length > 0).map((fact) => fact.key));
  const unknowns = requiredKeys.filter((key) => !knownKeys.has(key));

  // A translation is shown only beside its original text. Without an original, nothing is shown. The original is
  // labelled as a draft when speech recognition produced it.
  const fromSpeechRecognition = record.provenance.some((step) => step.stage === "asr");
  const transcript =
    record.transcriptOriginal === undefined
      ? undefined
      : {
          original: record.transcriptOriginal,
          ...(fromSpeechRecognition ? { draftLabel: AI_DRAFT_LABEL } : {}),
          ...(record.transcriptEnglish === undefined
            ? {}
            : { english: { text: record.transcriptEnglish, draftLabel: AI_DRAFT_LABEL } }),
        };

  const ocrCandidates: BriefOcrCandidate[] = record.ocrCandidates.map((candidate) => ({
    id: candidate.id,
    sourcePhotoBlobId: candidate.sourcePhotoBlobId,
    text: candidate.text,
    originalLanguage: candidate.originalLanguage,
    confirmed: false,
    draftLabel: AI_DRAFT_LABEL,
  }));

  return {
    reportedFacts,
    clinicianObservations,
    evidence: {
      ...(record.originalAudioBlobId === undefined ? {} : { audioBlobId: record.originalAudioBlobId }),
      ...(transcript === undefined ? {} : { transcript }),
      ocrCandidates,
    },
    unknowns,
    redFlags: { state: record.redFlagState, evidence: record.redFlagEvidence },
  };
}
