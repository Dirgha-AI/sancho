import { parentalAuthorityLive } from "../family/access.js";
import { CaregiverProxyConsent, MinorConsent } from "./schemas.js";

export const CAREGIVER_PROXY_REASONS = [
  "allowed",
  "invalid_consent",
  "not_explicit",
  "not_granted_by_subject",
  "subject_mismatch",
  "caregiver_mismatch",
  "revoked",
  "expired",
  "not_yet_granted",
] as const;
export type CaregiverProxyReason = (typeof CAREGIVER_PROXY_REASONS)[number];

export interface CaregiverProxyDecision {
  readonly allowed: boolean;
  readonly reason: CaregiverProxyReason;
}

export function evaluateCaregiverProxy(
  consent: unknown,
  request: { readonly caregiverId: string; readonly subjectId: string; readonly atISO: string },
): CaregiverProxyDecision {
  const parsed = CaregiverProxyConsent.safeParse(consent);
  if (!parsed.success) return { allowed: false, reason: "invalid_consent" };
  const edge = parsed.data;
  if (!edge.explicitConsent) return { allowed: false, reason: "not_explicit" };
  if (!edge.grantedBySubject) return { allowed: false, reason: "not_granted_by_subject" };
  if (edge.subjectId !== request.subjectId) return { allowed: false, reason: "subject_mismatch" };
  if (edge.caregiverId !== request.caregiverId) return { allowed: false, reason: "caregiver_mismatch" };
  if (edge.revokedAtISO !== undefined) return { allowed: false, reason: "revoked" };
  const at = Date.parse(request.atISO);
  if (!Number.isFinite(at)) return { allowed: false, reason: "invalid_consent" };
  if (Date.parse(edge.grantedAtISO) > at) return { allowed: false, reason: "not_yet_granted" };
  if (edge.expiresAtISO !== undefined && Date.parse(edge.expiresAtISO) <= at) {
    return { allowed: false, reason: "expired" };
  }
  return { allowed: true, reason: "allowed" };
}

export const MINOR_CONSENT_REASONS = [
  "allowed",
  "invalid_consent",
  "not_explicit",
  "guardian_consent_missing",
  "minor_assent_missing",
  "guardian_mismatch",
  "subject_mismatch",
  "adult_self_only",
] as const;
export type MinorConsentReason = (typeof MINOR_CONSENT_REASONS)[number];

export interface MinorConsentDecision {
  readonly allowed: boolean;
  readonly reason: MinorConsentReason;
}

/**
 * Minor proxy access needs explicit guardian consent, the minor's assent, and a
 * date of birth that still makes the subject a minor at the request instant.
 * At the 18th birthday boundary guardian access ends (adult_self_only).
 */
export function evaluateMinorConsent(
  consent: unknown,
  request: { readonly guardianId: string; readonly subjectId: string; readonly atISO: string },
): MinorConsentDecision {
  const parsed = MinorConsent.safeParse(consent);
  if (!parsed.success) return { allowed: false, reason: "invalid_consent" };
  const record = parsed.data;
  if (!record.explicitConsent) return { allowed: false, reason: "not_explicit" };
  if (!record.guardianConsent) return { allowed: false, reason: "guardian_consent_missing" };
  if (!record.minorAssent) return { allowed: false, reason: "minor_assent_missing" };
  if (record.guardianId !== request.guardianId) return { allowed: false, reason: "guardian_mismatch" };
  if (record.subjectId !== request.subjectId) return { allowed: false, reason: "subject_mismatch" };
  if (!Number.isFinite(Date.parse(request.atISO))) return { allowed: false, reason: "invalid_consent" };
  if (!parentalAuthorityLive(record.dateOfBirth, request.atISO)) {
    return { allowed: false, reason: "adult_self_only" };
  }
  return { allowed: true, reason: "allowed" };
}
