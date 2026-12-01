/**
 * Arniko redaction: strip structured identifiers from anything about to be stored
 * or logged. Deterministic and offline, so it runs at the tool boundary before a
 * payload is persisted.
 *
 * Honest scope: this pack covers structured identifiers only (Aadhaar, phone,
 * PAN, e-mail). Free-text names and addresses need the Arniko gazetteer and are
 * deliberately not attempted here, so the pack is marked `machine_draft` until a
 * reviewer signs off on the rules. A caller must not present it as fully reviewed.
 */

export const ARNIKO_PACK_REVIEW = "machine_draft" as const;
export type ArnikoPackReview = typeof ARNIKO_PACK_REVIEW;

interface RedactionRule {
  readonly id: string;
  readonly pattern: RegExp;
  readonly placeholder: string;
}

/**
 * Order matters: the 12-digit Aadhaar rule runs before the 10-digit phone rule, but
 * it must not fire on `+91` + a mobile (also 12 digits), so it refuses a match that
 * begins straight after a `+` or a digit.
 */
const RULES: readonly RedactionRule[] = [
  { id: "aadhaar", pattern: /(?<![\d+])\d{4}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g, placeholder: "[AADHAAR]" },
  { id: "pan", pattern: /\b[A-Z]{5}\d{4}[A-Z]\b/g, placeholder: "[PAN]" },
  { id: "phone", pattern: /(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}\b/g, placeholder: "[PHONE]" },
  { id: "email", pattern: /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, placeholder: "[EMAIL]" },
];

export interface RedactionFinding {
  readonly rule: string;
  readonly count: number;
}

export interface RedactionResult {
  readonly redacted: string;
  readonly findings: readonly RedactionFinding[];
  readonly packReview: ArnikoPackReview;
}

/** Replaces every structured identifier with a placeholder and reports the counts. */
export function redactText(text: string): RedactionResult {
  const findings: RedactionFinding[] = [];
  let redacted = text;
  for (const rule of RULES) {
    let count = 0;
    redacted = redacted.replace(rule.pattern, () => {
      count += 1;
      return rule.placeholder;
    });
    if (count > 0) {
      findings.push({ rule: rule.id, count });
    }
  }
  return { redacted, findings, packReview: ARNIKO_PACK_REVIEW };
}

/** The rule IDs this build redacts, so a caller can render an honest coverage note. */
export function redactionRuleIds(): readonly string[] {
  return RULES.map((rule) => rule.id);
}
