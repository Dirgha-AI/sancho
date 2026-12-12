import { PHI_FIELD_NAME_EXTRAS, PHI_FIELD_NAMES, normalizePhiFieldName } from "./phi-fields.js";

/**
 * Content-level PHI scanner.
 *
 * A field-name guard covers keys only; PHI can also be smuggled inside a question or
 * answer *value* ("Patient Jane Doe MRN 12345 phone …"). This scanner covers the value
 * side: honorific/named-patient patterns, email and phone numbers, grouped Aadhaar digit
 * patterns, MRN/UHID and date-of-birth labels, and case/separator-normalized PHI keys
 * (`patient_name`, `PatientName`, `patient-name`, …) embedded in text.
 *
 * Findings carry kind and span only — never the matched text — so a scan result is safe
 * to log, return from an API, or attach to a rejection reason. Callers that need to show a
 * human where a span is can slice their own input with `start`/`length`.
 *
 * Detectors are deliberately conservative regexes, not NER: this is a tripwire that fails
 * closed on recognisable PHI shapes, not a proof that arbitrary prose is PHI-free.
 */

/** What kind of PHI-shaped content a finding matched. Matched text is never included. */
export type PhiFindingKind =
  | "email"
  | "aadhaar"
  | "phone"
  | "honorific_name"
  | "named_patient"
  | "mrn_label"
  | "date_of_birth"
  | "phi_key";

export interface PhiFinding {
  readonly kind: PhiFindingKind;
  /** UTF-16 code-unit offset into the scanned string. */
  readonly start: number;
  /** Length in code units of the matched span (the span text itself is never returned). */
  readonly length: number;
}

export interface PhiScanResult {
  readonly clean: boolean;
  readonly findings: readonly PhiFinding[];
}

/** Thrown by the assert helpers. The message names kinds and counts only — never matched PHI. */
export class PhiScanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PhiScanError";
  }
}

/** Compatibility alias for callers written against the earlier name. */
export const SwarmPhiScanError = PhiScanError;

/** Normalized PHI key set shared with the field-name guard. */
const PHI_KEY_NORMALIZED_SET: ReadonlySet<string> = new Set([
  ...PHI_FIELD_NAMES.map(normalizePhiFieldName),
  ...PHI_FIELD_NAME_EXTRAS,
]);

interface Candidate extends PhiFinding {
  /** Lower runs first when spans overlap at the same start. */
  readonly priority: number;
}

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const AADHAAR_RE = /\b\d{4}[ -]\d{4}[ -]\d{4}\b/g;
const PHONE_DIGITS_RE = /\+?\d[\d\s().-]{7,}\d/g;
const HONORIFIC_NAME_RE =
  /\b(?:Dr|Mr|Mrs|Ms|Miss|Prof|Professor|Shri|Smt|Kumari|Pandit)\.?\s+(?:[A-Z][a-zA-Z'-]+\s+){0,2}[A-Z][a-zA-Z'-]+/g;
const NAMED_PATIENT_RE = /\b[Pp]atient\s+[A-Z][a-zA-Z'-]+\s+[A-Z][a-zA-Z'-]+/g;
const MRN_LABEL_RE =
  /\b(?:MRN|UHID|medical\s+record\s+(?:number|no\.?|#)|hospital\s+id)\s*[:#.]?\s*[A-Za-z0-9][A-Za-z0-9-]{2,}/gi;
const DATE_OF_BIRTH_RE = /\b(?:DOB|date\s+of\s+birth)\s*[:=]?\s*\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/gi;
const PHI_KEY_IN_TEXT_RE = /["']?([A-Za-z][A-Za-z0-9_-]{1,40})["']?\s*[:=]/g;

function digitCount(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (ch >= "0" && ch <= "9") count += 1;
  }
  return count;
}

function collect(candidates: Candidate[], kind: PhiFindingKind, priority: number, re: RegExp, text: string): void {
  re.lastIndex = 0;
  for (let match = re.exec(text); match !== null; match = re.exec(text)) {
    const start = match.index;
    candidates.push(Object.freeze({ kind, start, length: match[0].length, priority }));
    if (match[0].length === 0) re.lastIndex += 1;
  }
}

/** Sorts by start then priority and drops spans overlapped by an earlier kept finding. */
function mergeCandidates(candidates: readonly Candidate[]): readonly PhiFinding[] {
  const sorted = [...candidates].sort(
    (a, b) => a.start - b.start || a.priority - b.priority || b.length - a.length,
  );
  const kept: PhiFinding[] = [];
  let keptEnd = -1;
  for (const candidate of sorted) {
    if (candidate.start < keptEnd) continue;
    kept.push(Object.freeze({ kind: candidate.kind, start: candidate.start, length: candidate.length }));
    keptEnd = candidate.start + candidate.length;
  }
  return Object.freeze(kept);
}

/**
 * Scans one string for PHI-shaped content. Returns kind+span findings only; the span
 * slices the caller's own text, but the matched text is never copied into the result.
 */
export function scanForPhi(text: string): PhiScanResult {
  if (typeof text !== "string") {
    throw new PhiScanError("scanForPhi requires a string");
  }
  const candidates: Candidate[] = [];
  collect(candidates, "aadhaar", 0, AADHAAR_RE, text);
  collect(candidates, "email", 0, EMAIL_RE, text);
  collect(candidates, "mrn_label", 0, MRN_LABEL_RE, text);
  collect(candidates, "date_of_birth", 0, DATE_OF_BIRTH_RE, text);
  collect(candidates, "honorific_name", 2, HONORIFIC_NAME_RE, text);
  collect(candidates, "named_patient", 2, NAMED_PATIENT_RE, text);

  // Phone: digit runs of 10-15 digits (national or +country) that are not the grouped
  // Aadhaar shape above. Shorter digit runs (dates, amounts, MRN fragments) stay clean.
  PHONE_DIGITS_RE.lastIndex = 0;
  for (let match = PHONE_DIGITS_RE.exec(text); match !== null; match = PHONE_DIGITS_RE.exec(text)) {
    const digits = digitCount(match[0]);
    if (digits < 10 || digits > 15) continue;
    // ISO timestamps and dates contain separators the run regex mostly excludes, but a
    // 10+-digit run must not be a plain year-month-day without separators scoring here.
    candidates.push(
      Object.freeze({ kind: "phone", start: match.index, length: match[0].length, priority: 3 }),
    );
    if (match[0].length === 0) PHONE_DIGITS_RE.lastIndex += 1;
  }

  // PHI key variants embedded in text (JSON-ish or `key = value` smuggling). The span
  // covers the key token only; the value is caught by the value detectors above.
  PHI_KEY_IN_TEXT_RE.lastIndex = 0;
  for (let match = PHI_KEY_IN_TEXT_RE.exec(text); match !== null; match = PHI_KEY_IN_TEXT_RE.exec(text)) {
    const key = match[1] as string;
    if (!PHI_KEY_NORMALIZED_SET.has(normalizePhiFieldName(key))) continue;
    const keyStart = match.index + match[0].indexOf(key);
    candidates.push(Object.freeze({ kind: "phi_key", start: keyStart, length: key.length, priority: 1 }));
  }

  const findings = mergeCandidates(candidates);
  return Object.freeze({ clean: findings.length === 0, findings });
}

function scanValue(value: unknown, findings: PhiFinding[], ancestors: Set<object>): void {
  if (typeof value === "string") {
    findings.push(...scanForPhi(value).findings);
    return;
  }
  if (typeof value === "number") {
    // A bare long integer is a phone/Aadhaar digit run that lost its separators.
    if (Number.isInteger(value) && value > 0) {
      const digits = String(value);
      if (/^\d{10,15}$/.test(digits)) {
        findings.push(Object.freeze({ kind: "phone", start: 0, length: digits.length }));
      }
    }
    return;
  }
  if (value === null || typeof value !== "object") return;
  if (ancestors.has(value)) return;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      for (const item of value) scanValue(item, findings, ancestors);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (PHI_KEY_NORMALIZED_SET.has(normalizePhiFieldName(key))) {
        // Span is within the key string itself; the key name is structure, not a value.
        findings.push(Object.freeze({ kind: "phi_key", start: 0, length: key.length }));
      }
      scanValue(child, findings, ancestors);
    }
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Scans an arbitrary answer value (string, or nested arrays/objects of strings) for PHI,
 * including object keys. Findings use spans within the containing string leaf.
 */
export function validateAnswerText(answer: unknown): PhiScanResult {
  const findings: PhiFinding[] = [];
  scanValue(answer, findings, new Set());
  const frozen = Object.freeze(findings);
  return Object.freeze({ clean: frozen.length === 0, findings: frozen });
}

/**
 * Scans a question text. Accepts any `{ question }` shape structurally, so callers do not
 * need a job model to use the scanner; operational fields are not content and are ignored.
 */
export function validateJobText(job: { readonly question: string }): PhiScanResult {
  return scanForPhi(job.question);
}

function summarize(scan: PhiScanResult): string {
  const counts = new Map<PhiFindingKind, number>();
  for (const finding of scan.findings) counts.set(finding.kind, (counts.get(finding.kind) ?? 0) + 1);
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, count]) => `${kind} x${count}`)
    .join(", ");
}

/** Throws `PhiScanError` naming kinds/counts only when a question text carries PHI. */
export function assertNoPhiInJobText(job: { readonly question: string }): void {
  const scan = validateJobText(job);
  if (!scan.clean) {
    throw new PhiScanError(`question contains PHI-shaped content: ${summarize(scan)}`);
  }
}

/** Throws `PhiScanError` naming kinds/counts only when an answer value carries PHI. */
export function assertNoPhiInAnswerText(answer: unknown): void {
  const scan = validateAnswerText(answer);
  if (!scan.clean) {
    throw new PhiScanError(`answer contains PHI-shaped content: ${summarize(scan)}`);
  }
}
