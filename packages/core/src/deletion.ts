import { z } from "zod";
import { IsoInstant, NonEmpty, UuidV4 } from "./case/primitives.js";
import { OrganizationId } from "./tenant.js";

/**
 * Register-first deletion types (E5-T4 PR0). This module owns the record shape, the
 * state machine and the SLA clock arithmetic only — it stores nothing and purges
 * nothing. Durations are [OWNER-SET] proposals from the design, not legal promises.
 */

/** Proposed purge deadline after a request. [OWNER-SET] */
export const DELETION_SLA_HOURS = 72;
/** Proposed outer bound for pre-request backup copies to expire. [OWNER-SET] */
export const DELETION_BACKUP_DAYS = 30;
/** Version label recorded on each request so a later policy change is auditable. */
export const DELETION_POLICY_VERSION = "deletion-sla-v1-proposed" as const;

/**
 * A pseudonymised subject or actor reference: a domain-separated SHA-256 digest,
 * never a raw identifier (no email, name, IdP subject or case subject id).
 */
export const PseudonymisedSubjectRef = z
  .string()
  .regex(/^digest:sha256:[0-9a-f]{64}$/, "must be a pseudonymised sha256 digest, never a raw identifier");
export type PseudonymisedSubjectRef = z.infer<typeof PseudonymisedSubjectRef>;

export const Sha256Digest = z.string().regex(/^[0-9a-f]{64}$/, "must be a sha256 hex digest");
export type Sha256Digest = z.infer<typeof Sha256Digest>;

export const DeletionRequestState = z.enum([
  "requested",
  "verified",
  "purging",
  "purged",
  "legal_hold_paused",
  "rejected",
]);
export type DeletionRequestState = z.infer<typeof DeletionRequestState>;

/** Why the deletion was requested. Codes only — free text would risk carrying identifiers. */
export const DeletionReasonCode = z.enum([
  "subject_request",
  "consent_withdrawn",
  "wrong_patient_record",
  "duplicate_record",
  "org_admin_on_behalf",
  "retention_policy",
]);
export type DeletionReasonCode = z.infer<typeof DeletionReasonCode>;

export const LegalHoldReasonCode = z.enum(["litigation", "regulatory_request", "safety_review", "other"]);
export type LegalHoldReasonCode = z.infer<typeof LegalHoldReasonCode>;

/** States a hold may be placed from, and therefore the only states a release may reopen. */
export const DeletionPreHoldState = z.enum(["requested", "verified", "purging"]);
export type DeletionPreHoldState = z.infer<typeof DeletionPreHoldState>;

/**
 * Legal next states per state. `legal_hold_paused` lists every resumable state, but
 * the store narrows a release to the recorded `preHoldState` exactly — a release
 * never skips a stage. `purged` and `rejected` are terminal (no reopen).
 */
export const DELETION_REQUEST_TRANSITIONS: Readonly<Record<DeletionRequestState, readonly DeletionRequestState[]>> = {
  requested: ["verified", "rejected", "legal_hold_paused"],
  verified: ["purging", "rejected", "legal_hold_paused"],
  purging: ["purged", "legal_hold_paused"],
  legal_hold_paused: ["requested", "verified", "purging"],
  purged: [],
  rejected: [],
};

/** True when `from -> to` is a legal register transition. Skipping a stage is never legal. */
export function canTransitionDeletionRequest(
  from: DeletionRequestState,
  to: DeletionRequestState,
): boolean {
  return DELETION_REQUEST_TRANSITIONS[from].includes(to);
}

export const DeletionRequest = z
  .strictObject({
    id: UuidV4,
    organizationId: OrganizationId,
    /** Internal routing key for the register only; certificates carry `caseIdDigest`, never this. */
    caseId: UuidV4,
    /** Pseudonymised subject reference (`digest:sha256:…`). Raw identifiers are refused by schema. */
    subjectRef: PseudonymisedSubjectRef,
    state: DeletionRequestState,
    requestedAtISO: IsoInstant,
    verifiedAtISO: IsoInstant.optional(),
    /** Pseudonymised reference to whoever verified identity/authority. */
    verifiedByRef: PseudonymisedSubjectRef.optional(),
    reasonCode: DeletionReasonCode,
    /** Purge deadline. A legal hold pauses this clock; see `effectiveDeletionDeadlineAtISO`. */
    deadlineAtISO: IsoInstant,
    /** When pre-request backup copies must have expired. A legal hold does not extend this. */
    backupExpiresAtISO: IsoInstant,
    purgingStartedAtISO: IsoInstant.optional(),
    purgedAtISO: IsoInstant.optional(),
    rejectedAtISO: IsoInstant.optional(),
    legalHold: z.boolean(),
    legalHoldId: UuidV4.optional(),
    legalHoldReasonCode: LegalHoldReasonCode.optional(),
    legalHoldPlacedAtISO: IsoInstant.optional(),
    legalHoldReleasedAtISO: IsoInstant.optional(),
    preHoldState: DeletionPreHoldState.optional(),
    /** Total milliseconds the purge clock has been paused by released holds. */
    accumulatedHoldMs: z.number().int().nonnegative(),
    /** Placeholder fields for the future certificate (PR-B); digests only, never case content. */
    certificateDigest: Sha256Digest.optional(),
    caseIdDigest: Sha256Digest.optional(),
    manifestDigest: Sha256Digest.optional(),
    policyVersion: NonEmpty,
  })
  .superRefine((record, context) => {
    if (record.state !== "legal_hold_paused") {
      return;
    }
    if (!record.legalHold) {
      context.addIssue({ code: "custom", message: "legalHold must be true while paused", path: ["legalHold"] });
    }
    if (record.legalHoldPlacedAtISO === undefined) {
      context.addIssue({
        code: "custom",
        message: "legalHoldPlacedAtISO is required while paused",
        path: ["legalHoldPlacedAtISO"],
      });
    }
    if (record.preHoldState === undefined) {
      context.addIssue({
        code: "custom",
        message: "preHoldState is required while paused",
        path: ["preHoldState"],
      });
    }
  });
export type DeletionRequest = z.infer<typeof DeletionRequest>;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function parseInstantMs(value: string, field: string): number {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new Error(`${field} must be an ISO instant`);
  }
  return ms;
}

function positiveInt(value: number, field: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${field} must be a positive integer`);
  }
  return value;
}

/** Purge deadline for a request: `requestedAt + slaHours` (default 72h [OWNER-SET]). */
export function deletionDeadlineAtISO(requestedAtISO: string, slaHours: number = DELETION_SLA_HOURS): string {
  return new Date(parseInstantMs(requestedAtISO, "requestedAtISO") + positiveInt(slaHours, "slaHours") * HOUR_MS).toISOString();
}

/** Backup-expiry bound for a request: `requestedAt + backupDays` (default 30d [OWNER-SET]). */
export function deletionBackupExpiresAtISO(requestedAtISO: string, backupDays: number = DELETION_BACKUP_DAYS): string {
  return new Date(parseInstantMs(requestedAtISO, "requestedAtISO") + positiveInt(backupDays, "backupDays") * DAY_MS).toISOString();
}

/**
 * The deadline that applies at `nowISO`. While a legal hold is placed the clock is
 * paused, so the held time so far is added back and the remaining budget stays
 * constant until release materialises it into `deadlineAtISO`.
 */
export function effectiveDeletionDeadlineAtISO(
  record: Pick<DeletionRequest, "state" | "deadlineAtISO" | "legalHoldPlacedAtISO">,
  nowISO: string,
): string {
  const deadlineMs = parseInstantMs(record.deadlineAtISO, "deadlineAtISO");
  if (record.state !== "legal_hold_paused" || record.legalHoldPlacedAtISO === undefined) {
    return record.deadlineAtISO;
  }
  const heldMs = Math.max(0, parseInstantMs(nowISO, "nowISO") - parseInstantMs(record.legalHoldPlacedAtISO, "legalHoldPlacedAtISO"));
  return new Date(deadlineMs + heldMs).toISOString();
}

/** Milliseconds of purge budget left at `nowISO`; constant while a legal hold pauses the clock. */
export function deletionRemainingMs(record: DeletionRequest, nowISO: string): number {
  return (
    parseInstantMs(effectiveDeletionDeadlineAtISO(record, nowISO), "deadlineAtISO") - parseInstantMs(nowISO, "nowISO")
  );
}

/**
 * Clock fields after a hold release: the deadline moves out by the held duration
 * (release + remaining budget) and the held time accumulates for later holds.
 */
export function legalHoldReleaseClock(
  record: Pick<DeletionRequest, "deadlineAtISO" | "legalHoldPlacedAtISO" | "accumulatedHoldMs">,
  releasedAtISO: string,
): { readonly deadlineAtISO: string; readonly accumulatedHoldMs: number } {
  if (record.legalHoldPlacedAtISO === undefined) {
    throw new Error("legal hold is not placed");
  }
  const heldMs =
    parseInstantMs(releasedAtISO, "releasedAtISO") - parseInstantMs(record.legalHoldPlacedAtISO, "legalHoldPlacedAtISO");
  if (heldMs < 0) {
    throw new Error("releasedAtISO must not be before legalHoldPlacedAtISO");
  }
  return {
    deadlineAtISO: new Date(parseInstantMs(record.deadlineAtISO, "deadlineAtISO") + heldMs).toISOString(),
    accumulatedHoldMs: record.accumulatedHoldMs + heldMs,
  };
}
