import { z } from "zod";
import { NonEmpty, UuidV4 } from "../case/primitives.js";
import { OrganizationId, type TenantAction } from "../tenant.js";

/**
 * The minimum case facts an access decision needs. It is deliberately smaller than `CaseRecord`:
 * the policy only compares the tenant, the case subject and the assigned clinician.
 *
 * `subjectId` is the subject the case belongs to. A proxy context is expected to carry that
 * subject after the API has verified the proxy relationship; this record has no separate proxy
 * binding. It is optional only so a case whose access metadata was never recorded can be
 * represented: the policy fails closed for such a record (no caller is ever substituted as the
 * subject), except for an explicit audited break-glass `case_read`.
 */
export const CaseAccessRecord = z.strictObject({
  caseId: UuidV4,
  organizationId: OrganizationId,
  subjectId: NonEmpty.optional(),
  assignedClinicianId: NonEmpty.optional(),
});
export type CaseAccessRecord = z.infer<typeof CaseAccessRecord>;

/** Every stable reason a case access decision can carry. */
export const CASE_ACCESS_REASONS = [
  "allowed",
  "cross_tenant",
  "case_not_bound",
  "role_denied",
  "break_glass_invalid",
  "write_denied",
] as const;
export type CaseAccessReason = (typeof CASE_ACCESS_REASONS)[number];

export interface CaseAccessDecision {
  readonly allowed: boolean;
  readonly action: TenantAction;
  readonly reason: CaseAccessReason;
  /** True only when a validated break-glass claim, not the normal policy, allowed the read. */
  readonly breakGlass: boolean;
}

/**
 * Optional escalation input. Both values are `unknown` on purpose: they arrive from a request or
 * an event row and must be validated at runtime, never trusted because the type says boolean.
 */
export interface CaseAccessOptions {
  readonly breakGlass?: unknown;
  /** Free-text justification. It is validated for shape only and is never echoed to a log here. */
  readonly breakGlassReason?: unknown;
}

export type BreakGlassResult =
  | { readonly ok: true; readonly access: "read_only"; readonly temporary: true }
  | { readonly ok: false; readonly code: "break_glass_invalid" };
