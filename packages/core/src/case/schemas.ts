import { z } from "zod";
import { CapabilityTier, ReviewStatus } from "../language/registry.js";
import { PackReviewState } from "../language/packs.js";
import { RedFlagAnswer, RedFlagEvidence, RedFlagState } from "../redflags/types.js";
import {
  AI_DRAFT_LABEL,
  FactSource,
  IsoInstant,
  NonEmpty,
  SOURCES_REQUIRING_ORIGINAL_TEXT,
  UuidV4,
  isForbiddenFactKey,
} from "./primitives.js";

export const CASE_STATUSES = ["draft", "needs_review", "approved"] as const;
export const CaseStatus = z.enum(CASE_STATUSES);
export type CaseStatus = z.infer<typeof CaseStatus>;

const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The structured times for one medicine (amendment A4). Each listed time is a local clock time in the patient's
 * zone. The course ends after `durationDays`, or stays open until review. Exactly one of the two end rules applies.
 */
export const DoseSchedule = z
  .strictObject({
    timesOfDay: z.array(z.string().regex(CLOCK_TIME, "must be HH:MM")).min(1).max(6),
    startDate: z.iso.date(),
    durationDays: z.int().min(1).max(365).optional(),
    untilReview: z.literal(true).optional(),
  })
  .superRefine((schedule, context) => {
    if ((schedule.durationDays === undefined) === (schedule.untilReview === undefined)) {
      context.addIssue({
        code: "custom",
        message: "exactly one of durationDays or untilReview is required",
        path: ["durationDays"],
      });
    }
    if (new Set(schedule.timesOfDay).size !== schedule.timesOfDay.length) {
      context.addIssue({ code: "custom", message: "timesOfDay must not repeat", path: ["timesOfDay"] });
    }
  });
export type DoseSchedule = z.infer<typeof DoseSchedule>;

/** Fields a clinician approves for one medicine instruction. */

/** Clinician review state of one fact (amendment A1). `value` never changes after the model writes it. */
export const FactReviewStatus = z.enum(["drafted", "confirmed", "edited", "rejected"]);
export type FactReviewStatus = z.infer<typeof FactReviewStatus>;

/** Where a patient-audio or patient-text fact came from in the transcript (amendment A2). */
export const EvidenceRef = z.strictObject({
  answerId: UuidV4,
  audioBlobId: UuidV4.optional(),
  /** Where this fact starts and ends in the case audio, in milliseconds. Optional: a tap answer has no audio. */
  audioStartMs: z.int().min(0).optional(),
  audioEndMs: z.int().min(0).optional(),
  span: z
    .strictObject({
      start: z.int().min(0),
      end: z.int().min(0),
      /** The transcript text between `start` and `end`, in JavaScript string offsets. */
      text: z.string(),
    })
    .refine((span) => span.start <= span.end, { message: "span start must not be after end", path: ["end"] })
    .optional(),
})
.superRefine((ref, context) => {
  if (
    ref.audioStartMs !== undefined &&
    ref.audioEndMs !== undefined &&
    ref.audioEndMs <= ref.audioStartMs
  ) {
    context.addIssue({ code: "custom", message: "audio range must not be empty", path: ["audioEndMs"] });
  }
});
export type EvidenceRef = z.infer<typeof EvidenceRef>;

/** Sources that come from patient speech or text, so each fact must point at its transcript evidence. */
const SOURCES_REQUIRING_EVIDENCE: readonly FactSource[] = ["patient_audio", "patient_text"];

export const ReportedFact = z
  .strictObject({
    id: UuidV4,
    key: NonEmpty,
    value: z.string(),
    source: FactSource,
    confirmed: z.boolean(),
    language: NonEmpty,
    originalText: NonEmpty.optional(),
    draftLabel: z.literal(AI_DRAFT_LABEL).optional(),
    reviewStatus: FactReviewStatus.default("drafted"),
    /** The clinician's corrected value. Required when `reviewStatus` is `edited`. */
    clinicianValue: NonEmpty.optional(),
    evidenceRef: EvidenceRef.optional(),
    /**
     * The language pack that produced this fact, or an explicit null when no pack produced it. The field is
     * required so a missing pack can never be read as a reviewed one; null is a statement, not an omission.
     */
    packId: NonEmpty.nullable(),
    /** The review state of that pack at capture time. It travels with `packId` or is null beside a null pack id. */
    packReviewState: PackReviewState.nullable(),
  })
  .superRefine((fact, context) => {
    if ((fact.packId === null) !== (fact.packReviewState === null)) {
      context.addIssue({
        code: "custom",
        message: "pack id and pack review state must be given together",
        path: ["packReviewState"],
      });
    }
    // A button answer is not model output, so it can never claim a language pack.
    if (fact.source === "tap" && fact.packId !== null) {
      context.addIssue({ code: "custom", message: "a tap answer has no language pack", path: ["packId"] });
    }
    if (isForbiddenFactKey(fact.key)) {
      context.addIssue({ code: "custom", message: "fact key names clinical judgement", path: ["key"] });
    }
    if (SOURCES_REQUIRING_ORIGINAL_TEXT.includes(fact.source) && fact.originalText === undefined) {
      context.addIssue({ code: "custom", message: "originalText is required for this source", path: ["originalText"] });
    }
    if (SOURCES_REQUIRING_EVIDENCE.includes(fact.source) && fact.evidenceRef === undefined) {
      context.addIssue({ code: "custom", message: "evidenceRef is required for this source", path: ["evidenceRef"] });
    }
    if (fact.reviewStatus === "edited" && fact.clinicianValue === undefined) {
      context.addIssue({ code: "custom", message: "clinicianValue is required when edited", path: ["clinicianValue"] });
    }
    const expectedConfirmed = fact.reviewStatus === "confirmed" || fact.reviewStatus === "edited";
    if (fact.confirmed !== expectedConfirmed) {
      context.addIssue({ code: "custom", message: "confirmed must match reviewStatus", path: ["confirmed"] });
    }
  });
export type ReportedFact = z.infer<typeof ReportedFact>;

export const ConsentKind = z.enum(["microphone", "camera", "cloud_processing"]);
export type ConsentKind = z.infer<typeof ConsentKind>;

export const ConsentRecord = z.strictObject({
  id: UuidV4,
  kind: ConsentKind,
  granted: z.boolean(),
  recordedAtISO: IsoInstant,
  language: NonEmpty,
  textVersion: NonEmpty.optional(),
  cloudProvider: NonEmpty.optional(),
});
export type ConsentRecord = z.infer<typeof ConsentRecord>;

/** A text candidate read from a photo. It is never a confirmed medicine until a clinician acts on it. */
export const OcrCandidate = z.strictObject({
  id: UuidV4,
  sourcePhotoBlobId: UuidV4,
  text: NonEmpty,
  originalLanguage: NonEmpty,
  confirmed: z.literal(false),
});
export type OcrCandidate = z.infer<typeof OcrCandidate>;

/** Fields a clinician approves for one medicine instruction. */
const InstructionFields = {
  clinicianId: NonEmpty,
  approvedAtISO: IsoInstant,
  medicineName: NonEmpty,
  strength: NonEmpty,
  dose: NonEmpty,
  frequency: NonEmpty,
  /** A duration such as "7 days", or the text "until review". Display text only. `schedule` drives reminders. */
  duration: NonEmpty,
  /** The structured times that reminders follow (amendment A4). */
  schedule: DoseSchedule,
  patientLanguage: NonEmpty,
  instructionText: NonEmpty,
  instructionReview: ReviewStatus,
  acknowledgedUnreviewed: z.boolean(),
};

/**
 * A machine-drafted instruction needs a clinician to acknowledge that it is unreviewed. A missing review status
 * is never approved.
 */
function requireInstructionReview(
  value: { instructionReview: ReviewStatus; acknowledgedUnreviewed: boolean },
  context: z.core.$RefinementCtx,
): void {
  const allowed =
    value.instructionReview === "reviewed" ||
    (value.instructionReview === "machine_draft" && value.acknowledgedUnreviewed);
  if (!allowed) {
    context.addIssue({ code: "custom", message: "instruction is not reviewed", path: ["instructionReview"] });
  }
}

export const Prescription = z
  .strictObject({ id: UuidV4, ...InstructionFields })
  .superRefine(requireInstructionReview);
export type Prescription = z.infer<typeof Prescription>;

export const ApprovedInstruction = z
  .strictObject({ prescriptionId: UuidV4, ...InstructionFields })
  .superRefine(requireInstructionReview);
export type ApprovedInstruction = z.infer<typeof ApprovedInstruction>;

/** The reminder text is built from the approved fields. `text` must equal the composed lines exactly. */
export const Reminder = z
  .strictObject({
    id: UuidV4,
    prescriptionId: UuidV4,
    language: NonEmpty,
    medicineName: NonEmpty,
    strength: NonEmpty,
    instructionText: NonEmpty,
    greetingText: NonEmpty.optional(),
    text: NonEmpty,
  })
  .superRefine((reminder, context) => {
    const expected = [reminder.greetingText, reminder.medicineName, reminder.strength, reminder.instructionText]
      .filter((line): line is string => line !== undefined)
      .join("\n");
    if (reminder.text !== expected) {
      context.addIssue({ code: "custom", message: "text does not match the approved fields", path: ["text"] });
    }
  });
export type Reminder = z.infer<typeof Reminder>;

export const AuditEvent = z.strictObject({
  id: UuidV4,
  atISO: IsoInstant,
  actorType: z.enum(["clinician", "patient", "system"]),
  actorId: NonEmpty,
  action: z.string().regex(/^[a-z_]{1,64}$/),
  caseId: UuidV4,
  /** The fact this event changed (amendment A3). */
  factKey: NonEmpty.optional(),
  /** Previous and new fact values. These are health data, so `redact` removes them before any log. */
  before: z.string().optional(),
  after: z.string().optional(),
  /** Structural metadata only. Free text is not allowed here. */
  metadata: z.record(z.string().regex(/^[a-z_]{1,32}$/), z.union([z.number(), z.boolean()])).optional(),
});
export type AuditEvent = z.infer<typeof AuditEvent>;

export const TranslationStatus = z.enum(["not_requested", "pending", "complete", "failed"]);

export const ProvenanceStep = z.strictObject({
  stage: z.enum(["lid", "asr", "translate", "ocr", "extract"]),
  provider: NonEmpty,
  model: NonEmpty,
});
export type ProvenanceStep = z.infer<typeof ProvenanceStep>;

/** Transcript state of one answer (spec 05 design). A voice answer waits for its transcript, and a button answer has none. */
export const AnswerTranscriptStatus = z.enum(["none", "waiting", "done", "failed"]);
export type AnswerTranscriptStatus = z.infer<typeof AnswerTranscriptStatus>;

export const IntakeAnswer = z.strictObject({
  questionId: NonEmpty,
  answer: RedFlagAnswer,
  audioBlobId: UuidV4.optional(),
  transcriptOriginal: z.string().optional(),
  /** Required, so a missing status is never read as a finished transcript. */
  transcriptStatus: AnswerTranscriptStatus,
});
export type IntakeAnswer = z.infer<typeof IntakeAnswer>;

/** The full case. Every fact keeps its source, and every model output stays a draft until a clinician acts. */
export const CaseRecord = z.strictObject({
  id: UuidV4,
  createdAtISO: IsoInstant,
  languageDetected: NonEmpty.optional(),
  languagesSpoken: z.array(NonEmpty),
  scriptsObserved: z.array(NonEmpty),
  capabilityAtCapture: CapabilityTier,
  facts: z.array(ReportedFact),
  consents: z.array(ConsentRecord),
  answers: z.array(IntakeAnswer),
  originalAudioBlobId: UuidV4.optional(),
  transcriptOriginal: z.string().optional(),
  transcriptEnglish: z.string().optional(),
  translationStatus: TranslationStatus,
  ocrCandidates: z.array(OcrCandidate),
  redFlagState: RedFlagState,
  redFlagEvidence: z.array(RedFlagEvidence),
  clinicianStatus: CaseStatus,
  prescriptions: z.array(Prescription),
  provenance: z.array(ProvenanceStep),
  auditEvents: z.array(AuditEvent),
})
  .superRefine((record, context) => {
    // A span must quote the stored transcript exactly. Messages never include the text.
    record.facts.forEach((fact, index) => {
      const span = fact.evidenceRef?.span;
      if (span !== undefined && record.transcriptOriginal?.slice(span.start, span.end) !== span.text) {
        context.addIssue({
          code: "custom",
          message: "evidence span does not match the transcript",
          path: ["facts", index, "evidenceRef", "span"],
        });
      }
    });
  });
export type CaseRecord = z.infer<typeof CaseRecord>;
