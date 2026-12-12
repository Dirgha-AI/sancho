import type { ApprovedBrief } from "./brief";
import { checkPlainText } from "./guard";

/**
 * Runtime validator for approved briefs (R12 PR1).
 *
 * Fail-closed: any missing field, any item without approval provenance
 * (`approval.approvedBy` + `approval.approvedAtISO`), any count outside the
 * schema bounds, or any clinical string failing the plain-word /
 * number-format guards yields `{ ok: false, issues }` and the caller must
 * render the holding state instead (R12 §6 entry gate, §8.4).
 */

export type ValidationIssueCode =
  | "NOT_AN_OBJECT"
  | "MISSING_FIELD"
  | "EMPTY_TEXT"
  | "MISSING_PROVENANCE"
  | "INVALID_TIMESTAMP"
  | "INVALID_DATE"
  | "COUNT_OUT_OF_RANGE"
  | "MISSING_TIME"
  | "NOT_A_BOOLEAN"
  | "PLAIN_WORD"
  | "NUMBER_FORMAT";

export interface ValidationIssue {
  readonly path: string;
  readonly code: ValidationIssueCode;
  readonly message: string;
}

export type BriefValidation = { readonly ok: true; readonly value: ApprovedBrief } | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

const MAX_YOUR_WORDS = 3;
const MAX_CHOICES = 3;
const MIN_CHOICES = 2;
const MAX_TIMELINE = 5;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseableDate(value: string): boolean {
  return value.trim() !== "" && !Number.isNaN(Date.parse(value));
}

function checkApproval(raw: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(raw) || typeof raw["approvedBy"] !== "string" || raw["approvedBy"].trim() === "" || typeof raw["approvedAtISO"] !== "string" || raw["approvedAtISO"].trim() === "") {
    issues.push({ path: `${path}.approval`, code: "MISSING_PROVENANCE", message: "approval provenance (approvedBy, approvedAtISO) is required" });
    return;
  }
  if (!parseableDate(raw["approvedAtISO"])) {
    issues.push({ path: `${path}.approval.approvedAtISO`, code: "INVALID_TIMESTAMP", message: "approvedAtISO must be a parseable timestamp" });
  }
}

function checkText(raw: unknown, path: string, issues: ValidationIssue[]): void {
  if (typeof raw !== "string") {
    issues.push({ path, code: "MISSING_FIELD", message: "text is required" });
    return;
  }
  if (raw.trim() === "") {
    issues.push({ path, code: "EMPTY_TEXT", message: "text must not be empty" });
    return;
  }
  const check = checkPlainText(raw);
  for (const violation of check.plainWords) {
    issues.push({ path, code: "PLAIN_WORD", message: `banned plain-word term: ${violation.term}` });
  }
  for (const violation of check.numbers) {
    issues.push({ path, code: "NUMBER_FORMAT", message: `number format not allowed (${violation.kind}): ${violation.match}` });
  }
}

function checkLineArray(raw: unknown, path: string, min: number, max: number | null, issues: ValidationIssue[]): void {
  if (!Array.isArray(raw)) {
    issues.push({ path, code: "MISSING_FIELD", message: "array is required" });
    return;
  }
  if (raw.length < min || (max !== null && raw.length > max)) {
    issues.push({ path, code: "COUNT_OUT_OF_RANGE", message: `count ${raw.length} outside allowed range ${min}..${max ?? "no max"}` });
  }
  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      issues.push({ path: itemPath, code: "NOT_AN_OBJECT", message: "item must be an object" });
      return;
    }
    checkText(item["text"], `${itemPath}.text`, issues);
    checkApproval(item["approval"], itemPath, issues);
  });
}

/** Validate unknown input as an approved brief. Never throws; never echoes clinical text into messages beyond guard matches. */
export function validateApprovedBrief(raw: unknown): BriefValidation {
  const issues: ValidationIssue[] = [];
  if (!isRecord(raw)) {
    return { ok: false, issues: [{ path: "$", code: "NOT_AN_OBJECT", message: "brief must be an object" }] };
  }

  if (typeof raw["id"] !== "string" || raw["id"].trim() === "") {
    issues.push({ path: "id", code: "MISSING_FIELD", message: "brief id is required" });
  }

  checkLineArray(raw["yourWords"], "yourWords", 1, MAX_YOUR_WORDS, issues);

  const meaning = raw["meaning"];
  if (!isRecord(meaning)) {
    issues.push({ path: "meaning", code: "NOT_AN_OBJECT", message: "meaning block is required" });
  } else {
    checkText(meaning["text"], "meaning.text", issues);
    checkApproval(meaning["approval"], "meaning", issues);
  }

  const choices = raw["choices"];
  if (!Array.isArray(choices)) {
    issues.push({ path: "choices", code: "MISSING_FIELD", message: "choices array is required" });
  } else {
    if (choices.length < MIN_CHOICES || choices.length > MAX_CHOICES) {
      issues.push({ path: "choices", code: "COUNT_OUT_OF_RANGE", message: `choices count ${choices.length} outside allowed range ${MIN_CHOICES}..${MAX_CHOICES}` });
    }
    choices.forEach((choice, index) => {
      const choicePath = `choices[${index}]`;
      if (!isRecord(choice)) {
        issues.push({ path: choicePath, code: "NOT_AN_OBJECT", message: "choice must be an object" });
        return;
      }
      checkText(choice["label"], `${choicePath}.label`, issues);
      checkText(choice["benefit"], `${choicePath}.benefit`, issues);
      checkText(choice["effort"], `${choicePath}.effort`, issues);
      checkText(choice["watchouts"], `${choicePath}.watchouts`, issues);
      checkApproval(choice["approval"], choicePath, issues);
    });
  }

  const timeline = raw["timeline"];
  if (!Array.isArray(timeline)) {
    issues.push({ path: "timeline", code: "MISSING_FIELD", message: "timeline array is required" });
  } else {
    if (timeline.length < 1 || timeline.length > MAX_TIMELINE) {
      issues.push({ path: "timeline", code: "COUNT_OUT_OF_RANGE", message: `timeline count ${timeline.length} outside allowed range 1..${MAX_TIMELINE}` });
    }
    timeline.forEach((item, index) => {
      const itemPath = `timeline[${index}]`;
      if (!isRecord(item)) {
        issues.push({ path: itemPath, code: "NOT_AN_OBJECT", message: "timeline item must be an object" });
        return;
      }
      checkText(item["label"], `${itemPath}.label`, issues);
      const whenISO = item["whenISO"];
      const relativeLabel = item["relativeLabel"];
      const hasWhen = typeof whenISO === "string" && whenISO.trim() !== "";
      const hasRelative = typeof relativeLabel === "string" && relativeLabel.trim() !== "";
      if (!hasWhen && !hasRelative) {
        issues.push({ path: itemPath, code: "MISSING_TIME", message: "timeline item needs whenISO or relativeLabel" });
      }
      if (hasWhen && !parseableDate(whenISO)) {
        issues.push({ path: `${itemPath}.whenISO`, code: "INVALID_DATE", message: "whenISO must be a parseable date" });
      }
      if (hasRelative) {
        checkText(relativeLabel, `${itemPath}.relativeLabel`, issues);
      }
      if (typeof item["done"] !== "boolean") {
        issues.push({ path: `${itemPath}.done`, code: "NOT_A_BOOLEAN", message: "done must be a boolean" });
      }
      checkApproval(item["approval"], itemPath, issues);
    });
  }

  checkLineArray(raw["watchFors"], "watchFors", 1, null, issues);
  checkLineArray(raw["doctorQuestions"], "doctorQuestions", 1, null, issues);

  if (issues.length > 0) {
    return { ok: false, issues };
  }
  return { ok: true, value: raw as unknown as ApprovedBrief };
}
