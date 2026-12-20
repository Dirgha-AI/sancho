import { CoreValidationError } from "../errors.js";
import { bundledTerminologyRegister, findCodeSystem, type TerminologyCodeSystem } from "./register.js";

/** One FHIR R4 Coding, built only from a code system in the licence register. */
export interface FhirCoding {
  readonly system: string;
  readonly code: string;
  readonly display?: string;
}

/** One FHIR R4 CodeableConcept with validated codings and optional plain text. */
export interface FhirCodeableConcept {
  readonly coding: readonly FhirCoding[];
  readonly text?: string;
}

export interface CodingInput {
  readonly system: string;
  readonly code: string;
  readonly display?: string;
}

export interface CodeableConceptInput {
  readonly codings: readonly CodingInput[];
  readonly text?: string;
}

const WHITESPACE = /\s/;
const MAX_CODE_LENGTH = 128;
const MAX_DISPLAY_LENGTH = 200;

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function validateCode(code: string): string {
  const trimmed = code.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_CODE_LENGTH ||
    WHITESPACE.test(trimmed) ||
    hasControlCharacter(trimmed)
  ) {
    throw new CoreValidationError("Terminology coding");
  }
  return trimmed;
}

function validateDisplay(display: string): string {
  const trimmed = display.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_DISPLAY_LENGTH || hasControlCharacter(trimmed)) {
    throw new CoreValidationError("Terminology coding");
  }
  return trimmed;
}

/**
 * Builds one FHIR R4 Coding from the licence register. Fails closed on an unknown
 * code system (not in the register), an empty/malformed code or an invalid display.
 */
export function buildCoding(
  input: CodingInput,
  register: readonly TerminologyCodeSystem[] = bundledTerminologyRegister,
): FhirCoding {
  const entry = findCodeSystem(register, input.system);
  if (entry === undefined) {
    throw new CoreValidationError("Terminology coding");
  }
  const code = validateCode(input.code);
  if (input.display === undefined) {
    return { system: entry.system, code };
  }
  const display = validateDisplay(input.display);
  return { system: entry.system, code, display };
}

/**
 * Builds one FHIR R4 CodeableConcept. Every coding is validated against the
 * licence register; plain text is allowed on its own, but a concept with
 * neither codings nor text fails closed.
 */
export function buildCodeableConcept(
  input: CodeableConceptInput,
  register: readonly TerminologyCodeSystem[] = bundledTerminologyRegister,
): FhirCodeableConcept {
  const codings = input.codings.map((coding) => buildCoding(coding, register));
  const text = input.text === undefined ? undefined : validateDisplay(input.text);
  if (codings.length === 0 && text === undefined) {
    throw new CoreValidationError("Terminology coding");
  }
  return text === undefined ? { coding: codings } : { coding: codings, text };
}
