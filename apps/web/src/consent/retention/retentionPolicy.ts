/**
 * Retention policy for the data classes the web app records.
 *
 * Each class carries a proposed retention window, the purpose it is kept for and
 * a legal-basis label. Durations are [OWNER-SET] proposals from the design, not
 * legal promises; the label is what a reviewer checks against clinic policy.
 *
 * `check` is the single decision point and it fails closed: a record whose class
 * is not in the table is refused with a typed reason. It is never silently kept
 * and never silently deleted (the same rule as the server deletion lifecycle).
 */

export const DATA_CLASSES = ["intake_text", "transcript", "audio", "evidence_map", "receipt"] as const;
export type DataClass = (typeof DATA_CLASSES)[number];

/** Version label recorded beside decisions so a later policy change stays auditable. */
export const RETENTION_POLICY_VERSION = "retention-v1-proposed" as const;

export type RetentionPurpose = "care_delivery" | "safety_review" | "audit";
export type LegalBasisLabel = "consent" | "care_contract" | "legal_obligation";

export interface RetentionPolicy {
  readonly dataClass: DataClass;
  /** [OWNER-SET] proposal, in whole days from the record's creation. */
  readonly retentionDays: number;
  readonly purpose: RetentionPurpose;
  readonly legalBasis: LegalBasisLabel;
}

/**
 * Per-class windows. Audio is short-lived; clinical text and the evidence map
 * live for a care cycle; a receipt survives as audit evidence far longer.
 */
export const RETENTION_POLICIES: Readonly<Record<DataClass, RetentionPolicy>> = {
  intake_text: { dataClass: "intake_text", retentionDays: 365, purpose: "care_delivery", legalBasis: "consent" },
  transcript: { dataClass: "transcript", retentionDays: 365, purpose: "care_delivery", legalBasis: "consent" },
  audio: { dataClass: "audio", retentionDays: 30, purpose: "care_delivery", legalBasis: "consent" },
  evidence_map: { dataClass: "evidence_map", retentionDays: 365, purpose: "safety_review", legalBasis: "care_contract" },
  receipt: { dataClass: "receipt", retentionDays: 2555, purpose: "audit", legalBasis: "legal_obligation" },
};

export function isDataClass(value: string): value is DataClass {
  return (DATA_CLASSES as readonly string[]).includes(value);
}

/** The policy for a class, or undefined when unknown (callers must fail closed). */
export function policyFor(dataClass: string): RetentionPolicy | undefined {
  return isDataClass(dataClass) ? RETENTION_POLICIES[dataClass] : undefined;
}

const DAY_MS = 86_400_000;

export type RetentionRefusalReason = "unknown_data_class" | "invalid_timestamp";

export interface RetentionRecord {
  /** Deliberately `string`: an unknown class must reach `check` to be refused, not be a type error. */
  readonly dataClass: string;
  /** ISO 8601 instant the record was created. */
  readonly createdAt: string;
}

export type RetentionDecision =
  | { readonly action: "keep"; readonly dataClass: DataClass; readonly expiresAt: string; readonly remainingMs: number }
  | { readonly action: "delete"; readonly dataClass: DataClass; readonly expiresAt: string; readonly overdueMs: number }
  | { readonly action: "refuse"; readonly reason: RetentionRefusalReason; readonly dataClass: string };

function parseInstant(value: string): number | undefined {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * Expiry instant for a class: creation plus the policy's whole days, computed in
 * milliseconds so leap years and month lengths cannot skew it. Undefined when the
 * class is unknown or the timestamp does not parse.
 */
export function expiresAtISO(dataClass: string, createdAt: string): string | undefined {
  const policy = policyFor(dataClass);
  const createdMs = parseInstant(createdAt);
  if (policy === undefined || createdMs === undefined) return undefined;
  return new Date(createdMs + policy.retentionDays * DAY_MS).toISOString();
}

/**
 * Keep or delete one record at `now`. The window is half-open: the record is
 * deleted from the expiry instant onwards (`now >= expiresAt`) and kept strictly
 * before it. An unknown class or an unparsable timestamp is refused.
 */
export function check(now: string, record: RetentionRecord): RetentionDecision {
  const policy = policyFor(record.dataClass);
  const nowMs = parseInstant(now);
  const createdMs = parseInstant(record.createdAt);
  if (policy === undefined) return { action: "refuse", reason: "unknown_data_class", dataClass: record.dataClass };
  if (nowMs === undefined || createdMs === undefined) {
    return { action: "refuse", reason: "invalid_timestamp", dataClass: record.dataClass };
  }
  const expiresMs = createdMs + policy.retentionDays * DAY_MS;
  const expiresAt = new Date(expiresMs).toISOString();
  return nowMs >= expiresMs
    ? { action: "delete", dataClass: policy.dataClass, expiresAt, overdueMs: nowMs - expiresMs }
    : { action: "keep", dataClass: policy.dataClass, expiresAt, remainingMs: expiresMs - nowMs };
}
