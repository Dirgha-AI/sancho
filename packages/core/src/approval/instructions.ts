import { createUuidV4 } from "../case/ids.js";
import { ApprovedInstruction, Reminder } from "../case/schemas.js";
import { CoreValidationError } from "../errors.js";
import { normaliseLanguageTag } from "../language/tags.js";
import { isReviewedGreeting, type ReviewedGreeting } from "./greetings.js";

export type MissingFieldResult = { readonly ok: false; readonly missing: readonly string[] };
export type ApprovedResult = { readonly ok: true; readonly value: ApprovedInstruction } | MissingFieldResult;

/** Input names as the caller passes them. `id` is the prescription ID. */
const INPUT_FIELDS = [
  "id",
  "clinicianId",
  "approvedAtISO",
  "medicineName",
  "strength",
  "dose",
  "frequency",
  "duration",
  "schedule",
  "patientLanguage",
  "instructionText",
  "instructionReview",
] as const;

/** Maps a schema path back to the input field name. */
function inputName(schemaField: string): string {
  return schemaField === "prescriptionId" ? "id" : schemaField;
}

/**
 * Creates an approved instruction from a prescription. The result is a data value, never an exception, so the caller
 * can show the missing field names. The result carries no input values. A machine draft is approved only when the
 * clinician set `acknowledgedUnreviewed`.
 */
export function createApprovedInstruction(input: unknown): ApprovedResult {
  if (typeof input !== "object" || input === null) {
    return { ok: false, missing: [...INPUT_FIELDS] };
  }
  const record = input as Record<string, unknown>;
  const candidate: Record<string, unknown> = {};
  for (const field of INPUT_FIELDS) {
    if (field === "id") {
      candidate.prescriptionId = record.id;
    } else {
      candidate[field] = record[field];
    }
  }
  candidate.acknowledgedUnreviewed = record.acknowledgedUnreviewed === true;

  const result = ApprovedInstruction.safeParse(candidate);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  const names = result.error.issues.map((issue) => inputName(String(issue.path[0] ?? "")));
  const missing = [...new Set(names)].filter((name) => name.length > 0).sort();
  return { ok: false, missing: missing.length > 0 ? missing : ["instructionReview"] };
}

/**
 * Builds the reminder text from an approved instruction. The text holds the greeting (only when it is reviewed for
 * the patient's language), then the medicine name, the strength, and the approved instruction, each on its own line.
 * No other words are added.
 */
export function buildReminder(instruction: ApprovedInstruction, greeting?: ReviewedGreeting): Reminder {
  const approved = ApprovedInstruction.safeParse(instruction);
  if (!approved.success) {
    throw new CoreValidationError("Approved instruction");
  }
  const value = approved.data;
  if (greeting !== undefined) {
    if (!isReviewedGreeting(greeting)) {
      throw new CoreValidationError("Reminder greeting");
    }
    if (normaliseLanguageTag(greeting.language) !== normaliseLanguageTag(value.patientLanguage)) {
      throw new CoreValidationError("Reminder greeting");
    }
  }
  const greetingText = greeting?.text;
  const lines = [greetingText, value.medicineName, value.strength, value.instructionText].filter(
    (line): line is string => line !== undefined,
  );
  return Reminder.parse({
    id: createUuidV4(),
    prescriptionId: value.prescriptionId,
    language: normaliseLanguageTag(value.patientLanguage),
    medicineName: value.medicineName,
    strength: value.strength,
    instructionText: value.instructionText,
    ...(greetingText === undefined ? {} : { greetingText }),
    text: lines.join("\n"),
  });
}
