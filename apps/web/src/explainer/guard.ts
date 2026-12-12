/**
 * Plain-word and number-format guards for explainer text (R12 PR1).
 *
 * Ban list source: R12 §10 PR1 test 1, drawn from AHRQ Health Literacy
 * Universal Precautions Tool 5 plain-language table (say "high blood
 * pressure" not the latin form, "pain killer" not the latin form, etc.),
 * plus the PR1 instruction terms. A banned term may appear only with an
 * approved plain gloss — that exception path is a brief-level concern for a
 * later PR; here the guard simply reports every match fail-closed.
 *
 * Number rule (R12 §5.4): frequencies as "X out of Y" or plain counts only.
 * Percent signs/words, relative-risk phrasing, and decimals are refused.
 */

export const PLAIN_WORD_BAN_LIST = [
  "diagnosis",
  "prognosis",
  "diagnostic",
  "dosage",
  "dose",
  "doses",
  "mg",
  "milligram",
  "milligrams",
  "percentage",
  "percent",
  "%",
  "hypertension",
  "hyperglycemia",
  "hyperglycaemia",
  "hypoglycemia",
  "hypoglycaemia",
  "anticoagulant",
  "analgesic",
  "febrile",
  "inflammation",
  "lesion",
  "lipid",
  "lipids",
  "obese",
  "obesity",
  "osteoporosis",
  "benign",
  "utilize",
  "utilise",
  "exacerbate",
  "sufficient",
  "regarding",
  "administer",
  "contraindication",
  "contraindications",
] as const;

export interface PlainWordViolation {
  readonly term: string;
  readonly match: string;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PLAIN_PATTERNS: readonly { readonly term: string; readonly pattern: RegExp }[] = PLAIN_WORD_BAN_LIST.map((term) => ({
  term,
  pattern: term === "%" ? /%/g : new RegExp(`\\b${escapeRegExp(term)}\\b`, "gi"),
}));

/** Every banned plain-word match in `text`, in ban-list order. Empty array means clean. */
export function findPlainWordViolations(text: string): PlainWordViolation[] {
  const violations: PlainWordViolation[] = [];
  for (const { term, pattern } of PLAIN_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      violations.push({ term, match: match[0] });
    }
  }
  return violations;
}

export type NumberFormatKind = "percent-sign" | "percent-word" | "relative-risk" | "decimal";

export interface NumberFormatViolation {
  readonly kind: NumberFormatKind;
  readonly match: string;
}

const NUMBER_PATTERNS: readonly { readonly kind: NumberFormatKind; readonly pattern: RegExp }[] = [
  { kind: "percent-sign", pattern: /%/g },
  { kind: "percent-word", pattern: /\bpercent(age)?\b/gi },
  { kind: "relative-risk", pattern: /\b\d+(?:\.\d+)?\s*(?:%|percent(?:age)?)\s*(?:less|lower|more|higher|reduction|risk)\b|\btimes\s+(?:more|less)\s+likely\b|\bless\s+likely\b|\bmore\s+likely\b/gi },
  { kind: "decimal", pattern: /\b\d+\.\d+\b/g },
];

/**
 * Number-format violations in `text`. "3 out of 10 people" and plain counts
 * ("in 7 days", "2 tablets" as words/ints) pass; percent forms of any kind,
 * relative-risk phrasing, and decimals do not.
 */
export function findNumberFormatViolations(text: string): NumberFormatViolation[] {
  const violations: NumberFormatViolation[] = [];
  for (const { kind, pattern } of NUMBER_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      violations.push({ kind, match: match[0] });
    }
  }
  return violations;
}

export interface PlainTextCheck {
  readonly plainWords: readonly PlainWordViolation[];
  readonly numbers: readonly NumberFormatViolation[];
}

/** Combined plain-word + number-format check for one string. */
export function checkPlainText(text: string): PlainTextCheck {
  return { plainWords: findPlainWordViolations(text), numbers: findNumberFormatViolations(text) };
}

/** True when the text passes both guards. */
export function passesPlainText(text: string): boolean {
  const check = checkPlainText(text);
  return check.plainWords.length === 0 && check.numbers.length === 0;
}
