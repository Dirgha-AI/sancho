/**
 * Field names that would carry personal health information.
 *
 * Extracted so the content PHI scanner can share one definition of what counts as a PHI
 * key without depending on any job or pool model. A field-name guard and the text scanner
 * normalize keys the same way, so they cannot disagree on case or separator variants.
 */

/** Field names that would carry PHI. */
export const PHI_FIELD_NAMES = [
  "patientName",
  "patientId",
  "mrn",
  "dateOfBirth",
  "dob",
  "phone",
  "phoneNumber",
  "email",
  "address",
  "homeAddress",
  "aadhaar",
  "ssn",
  "insuranceId",
  "faceImage",
  "biometric",
] as const;

export type PhiFieldName = (typeof PHI_FIELD_NAMES)[number];

/**
 * Separator/case-normalized form of a field name (`PatientName`, `patient_name` and
 * `patient-name` all normalize to `patientname`).
 */
export function normalizePhiFieldName(key: string): string {
  return key.toLowerCase().replace(/[-_ ]/g, "");
}

/** Additional normalized PHI key spellings beyond `PHI_FIELD_NAMES`. */
export const PHI_FIELD_NAME_EXTRAS = [
  "fullname",
  "patientfullname",
  "contactnumber",
  "mobilenumber",
  "aadhar",
  "aadhaarnumber",
  "medicalrecordnumber",
  "uhid",
] as const;

const PHI_FIELD_NORMALIZED_SET: ReadonlySet<string> = new Set([
  ...PHI_FIELD_NAMES.map(normalizePhiFieldName),
  ...PHI_FIELD_NAME_EXTRAS,
]);

/** True when a key names PHI in any case or separator spelling. */
export function isPhiFieldName(key: string): boolean {
  return PHI_FIELD_NORMALIZED_SET.has(normalizePhiFieldName(key));
}

/** The keys of `T` that are PHI field names. `never` means the type is PHI-free. */
export type PhiFieldsOf<T> = Extract<keyof T, PhiFieldName>;
