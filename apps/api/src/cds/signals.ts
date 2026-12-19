import {
  bundledRedFlagPack,
  evaluateRedFlags,
  isLanguageReviewed,
  resolvePhraseLanguage,
  type CaseRecord,
  type OrderSelectSignals,
  type PatientViewSignals,
  type RedFlagAnswer,
} from "@sancho/core";

/**
 * Structural signal extraction for CDS rules.
 *
 * Everything entering the rule engine is a boolean, count or closed enum.
 * Clinical text (transcript, medicine name, instruction, OCR text, patient
 * identifiers) is consumed locally to derive those signals and is never
 * placed in a rule trace, card, audit row or log line.
 */

function answersByQuestion(record: CaseRecord): Record<string, RedFlagAnswer> {
  const explicit: Record<string, RedFlagAnswer> = {};
  for (const answer of record.answers) {
    explicit[answer.questionId] = answer.answer;
  }
  return explicit;
}

/** Recompute the deterministic red-flag screen from the stored case and project structural signals. */
export function patientViewSignalsForRecord(record: CaseRecord): PatientViewSignals {
  const explicit = answersByQuestion(record);
  const language = record.languageDetected ?? record.languagesSpoken[0] ?? "en";
  const derived = evaluateRedFlags({
    language,
    languagesSpoken: record.languagesSpoken,
    transcript: record.transcriptOriginal,
    answers: explicit,
    pack: bundledRedFlagPack,
  });
  const resolvedLanguage = resolvePhraseLanguage(bundledRedFlagPack, language);
  const languageReviewed = isLanguageReviewed(bundledRedFlagPack, resolvedLanguage);
  const allExplicitNo =
    bundledRedFlagPack.questions.length > 0 &&
    bundledRedFlagPack.questions.every((question) => explicit[question.id] === "no");
  return {
    redFlagState: derived.state,
    explicitYesCount: derived.evidence.filter((item) => item.kind === "question").length,
    phraseEvidenceCount: derived.evidence.filter((item) => item.kind === "phrase").length,
    languageReviewed,
    allExplicitNo,
  };
}

/** Locally parsed fields of one draft MedicationRequest; never serialized into traces/cards. */
export interface DraftMedicationSummary {
  readonly resourceId?: string;
  readonly medicationText?: string;
  readonly hasMedication: boolean;
  readonly hasDoseInstruction: boolean;
  readonly hasSchedule: boolean;
  readonly hasDuration: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function medicationTextOf(resource: Record<string, unknown>): string | undefined {
  const concept = resource.medicationCodeableConcept;
  if (isRecord(concept)) {
    const direct = nonEmptyString(concept.text);
    if (direct !== undefined) return direct;
    if (Array.isArray(concept.coding)) {
      for (const coding of concept.coding) {
        if (isRecord(coding)) {
          const display = nonEmptyString(coding.display) ?? nonEmptyString(coding.code);
          if (display !== undefined) return display;
        }
      }
    }
  }
  const reference = resource.medicationReference;
  if (isRecord(reference)) {
    return nonEmptyString(reference.display) ?? nonEmptyString(reference.reference);
  }
  return undefined;
}

/** Parses one draft order resource; returns undefined for non-MedicationRequest resources. */
export function parseDraftMedicationRequest(resource: unknown): DraftMedicationSummary | undefined {
  if (!isRecord(resource) || resource.resourceType !== "MedicationRequest") return undefined;
  const medicationText = medicationTextOf(resource);
  const instructions = Array.isArray(resource.dosageInstruction) ? resource.dosageInstruction.filter(isRecord) : [];
  const hasDoseInstruction = instructions.some((instruction) => {
    if (nonEmptyString(instruction.patientInstruction) !== undefined) return true;
    if (nonEmptyString(instruction.text) !== undefined) return true;
    return (
      Array.isArray(instruction.doseAndRate) &&
      instruction.doseAndRate.some((item) => isRecord(item) && (item.doseQuantity !== undefined || item.doseRange !== undefined))
    );
  });
  const hasSchedule = instructions.some((instruction) => isRecord(instruction.timing));
  const hasDuration = instructions.some((instruction) => {
    const timing = instruction.timing;
    if (!isRecord(timing)) return false;
    const repeat = timing.repeat;
    if (!isRecord(repeat)) return false;
    const bounds = repeat.boundsDuration;
    if (isRecord(bounds)) {
      const value = bounds.value;
      if (typeof value === "number" && Number.isFinite(value) && value > 0) return true;
    }
    const count = repeat.count;
    return typeof count === "number" && Number.isFinite(count) && count > 0;
  });
  const resourceId = nonEmptyString(resource.id);
  return {
    ...(resourceId === undefined ? {} : { resourceId }),
    ...(medicationText === undefined ? {} : { medicationText }),
    hasMedication: medicationText !== undefined || resource.medicationReference !== undefined,
    hasDoseInstruction,
    hasSchedule,
    hasDuration,
  };
}

function normalizeForMatch(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function hasMatchingClinicianApproval(record: CaseRecord, prescription: CaseRecord["prescriptions"][number]): boolean {
  return record.auditEvents.some(
    (event) =>
      event.action === "approve_instruction" &&
      event.actorType === "clinician" &&
      event.actorId === prescription.clinicianId &&
      event.atISO === prescription.approvedAtISO &&
      event.caseId === record.id,
  );
}

/** Derive structural order-select signals by matching the draft against the stored case. */
export function orderSelectSignalsForDraft(
  record: CaseRecord,
  draft: DraftMedicationSummary,
): OrderSelectSignals {
  const orderText = draft.medicationText === undefined ? "" : normalizeForMatch(draft.medicationText);
  const matchedPrescription =
    orderText.length === 0
      ? undefined
      : record.prescriptions.find((prescription) => {
          const full = normalizeForMatch(`${prescription.medicineName} ${prescription.strength}`);
          const name = normalizeForMatch(prescription.medicineName);
          return orderText === full || orderText === name;
        });
  const approvedByClinician =
    matchedPrescription !== undefined && hasMatchingClinicianApproval(record, matchedPrescription);
  const instructionReviewed =
    matchedPrescription !== undefined && matchedPrescription.instructionReview === "reviewed";
  const unconfirmedOcrMatch =
    orderText.length >= 3 &&
    record.ocrCandidates.some((candidate) => {
      if (candidate.confirmed) return false;
      const candidateText = normalizeForMatch(candidate.text);
      if (candidateText.length < 3) return false;
      return candidateText === orderText || candidateText.includes(orderText) || orderText.includes(candidateText);
    });
  return {
    hasMedication: draft.hasMedication,
    hasDoseInstruction: draft.hasDoseInstruction,
    hasSchedule: draft.hasSchedule,
    hasDuration: draft.hasDuration,
    approvedByClinician,
    instructionReviewed,
    unconfirmedOcrMatch,
  };
}
