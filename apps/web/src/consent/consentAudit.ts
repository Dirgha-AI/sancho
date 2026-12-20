/**
 * Privacy-safe consent audit events (SA6).
 *
 * Consent changes are operational events, never a place for health content.
 * This module projects a consent record onto a fixed allowlist so a caller
 * cannot leak a transcript, name, phone number or identifier into a log line
 * by passing a wider object.
 */

import type { ConsentKind } from "./consent";

export type ConsentAuditAction = "consent_recorded" | "consent_withdrawn";

export interface ConsentAuditEvent {
  readonly event: ConsentAuditAction;
  readonly kind: ConsentKind;
  readonly granted: boolean;
  readonly language: string;
  readonly noticeVersion: string;
  readonly atISO: string;
}

export interface ConsentAuditSource {
  readonly kind: ConsentKind;
  readonly granted: boolean;
  readonly language: string;
  readonly recordedAtISO: string;
  readonly textVersion?: string;
}

export function consentAuditEvent(action: ConsentAuditAction, record: ConsentAuditSource): ConsentAuditEvent {
  return {
    event: action,
    kind: record.kind,
    granted: record.granted,
    language: record.language,
    noticeVersion: record.textVersion ?? "unknown",
    atISO: record.recordedAtISO,
  };
}

/** Serializes only the allowlisted fields; extra properties on the source never reach the line. */
export function serializeConsentAuditLine(action: ConsentAuditAction, record: ConsentAuditSource): string {
  return JSON.stringify(consentAuditEvent(action, record));
}
