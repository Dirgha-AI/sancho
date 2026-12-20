import { createAuditId } from "@sancho/core";

/**
 * Platform audit events for actions that have no surviving case-bound trail (E5 PR1).
 *
 * This is the in-memory precursor of the tenant-scoped audit ledger in the E5 design
 * (§3.2): same field vocabulary, no core schema change. Auth failures have no case yet
 * and a `case_deleted` case-bound event would be erased with the case, so both go here;
 * durable/tenant storage lands with the ledger PR.
 *
 * PHI-free by construction: metadata values are numbers/booleans only (mirroring core's
 * `AuditEvent.metadata` grammar), `before`/`after`/`factKey` do not exist here, and the
 * route is sanitized so it can never carry a credential, a query string, or a raw id.
 */
export type PlatformAuditAction =
  | "authn_failed"
  | "case_deleted"
  // E5 PR3 catalogue (provider egress, voice, consent refusal, guardrail,
  // research lifecycle, KMS/config). Provider *names/models* are strings and
  // never enter metadata: they stay in provenance/logs (design §1.3); the
  // action token + sanitized route carry the capability that egressed.
  | "asr_invoked"
  | "lid_invoked"
  | "translate_invoked"
  | "tts_invoked"
  | "ocr_invoked"
  | "extract_invoked"
  | "chat_invoked"
  | "crew_invoked"
  | "asr_failed"
  | "lid_failed"
  | "translate_failed"
  | "tts_failed"
  | "ocr_failed"
  | "extract_failed"
  | "chat_failed"
  | "crew_failed"
  | "voice_session_issued"
  | "voice_failed"
  | "consent_refused"
  | "guardrail_refused"
  | "guardrail_clamped"
  | "guardrail_clinician_review"
  | "guardrail_allowed"
  | "research_brief_created"
  | "research_brief_exported"
  | "research_brief_refused"
  | "lab_brief_released"
  | "lab_brief_withheld"
  | "lab_brief_denied"
  | "lab_brief_refused"
  | "lab_board_read"
  | "kms_key_unavailable"
  | "kms_key_revoked"
  | "config_applied"
  | "boot_refused"
  // Dual-Surface trace events (regtrace PR3/PR5b), routed through this
  // ledger-first sink as the single emission path (see regulator routes).
  | "mode_entered"
  | "trace_shown"
  | "trace_hidden"
  | "deletion_requested"
  | "deletion_verified"
  | "deletion_refused"
  | "deletion_purged"
  | "appointment_created"
  | "appointment_rescheduled"
  | "appointment_cancelled"
  | "appointment_read"
  | "appointment_refused"
  | "family_member_added"
  | "family_grant_created"
  | "family_grant_revoked"
  | "family_grant_revoke_all"
  | "family_optin_changed"
  | "family_projection_shown"
  // Shared-device / handover slice (SA5): handover, lock, subject-scoped
  // access/export/wipe, denied cross-subject access, caregiver/minor consent.
  | "device_handover"
  | "device_lock"
  | "subject_access"
  | "subject_access_denied"
  | "subject_wipe"
  | "caregiver_proxy_consent"
  | "minor_guardian_consent"
  // SA11: CDS Hooks invocations, clinician overrides and FHIR audit export.
  | "cds_hook_invoked"
  | "cds_override_recorded"
  | "audit_exported";

export interface PlatformAuditEvent {
  /** Server-minted event id (`createAuditId`), never client-supplied. */
  readonly id: string;
  /** Server-side timestamp (the app's configured clock), never client-supplied. */
  readonly atISO: string;
  readonly actorType: "clinician" | "patient" | "system";
  /** Verified token subject only ("unauthenticated" for pre-auth failures), never a body field. */
  readonly actorId: string;
  readonly action: PlatformAuditAction;
  /** Verified tenant when one is known; undefined for pre-auth failures (claims are untrusted then). */
  readonly organizationId?: string;
  /** Present only when a verified caller named the case (deletion); never parsed off an unauthenticated path. */
  readonly caseId?: string;
  /** Sanitized `METHOD /v1/...` route template: UUID segments replaced, no query string. */
  readonly route?: string;
  /** Number/boolean structural metadata only, keys from a fixed per-action vocabulary. */
  readonly metadata?: Readonly<Record<string, number | boolean>>;
}

export type PlatformAuditSink = (event: PlatformAuditEvent) => void | Promise<void>;

const UUID_V4 = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi;

/** `POST /v1/cases/{id}/fhir` — method plus path with any UUIDv4 segment replaced; query never included. */
export function sanitizeRoute(method: string, path: string): string {
  const cleanPath = path.split("?")[0]?.replace(UUID_V4, "{id}") ?? "";
  return `${method.toUpperCase()} ${cleanPath}`;
}

export function createPlatformAuditEvent(input: {
  readonly now: () => number;
  readonly actorType: PlatformAuditEvent["actorType"];
  readonly actorId: string;
  readonly action: PlatformAuditAction;
  readonly organizationId?: string;
  readonly caseId?: string;
  readonly route?: string;
  readonly metadata?: Readonly<Record<string, number | boolean>>;
}): PlatformAuditEvent {
  return {
    id: createAuditId(),
    atISO: new Date(input.now()).toISOString(),
    actorType: input.actorType,
    actorId: input.actorId,
    action: input.action,
    ...(input.organizationId === undefined ? {} : { organizationId: input.organizationId }),
    ...(input.caseId === undefined ? {} : { caseId: input.caseId }),
    ...(input.route === undefined ? {} : { route: input.route }),
    ...(input.metadata === undefined ? {} : { metadata: { ...input.metadata } }),
  };
}
