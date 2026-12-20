/**
 * Consent status matrix, history and export (SA6).
 *
 * The web stores small per-capability consent records. This module is the one
 * place that decides whether a stored record is still usable at an instant,
 * using the same fail-closed rules as the server and the v2 consent edge:
 * withdrawal is permanent, expiry is inclusive at the boundary, a future
 * grant is not usable yet, and malformed data is refused instead of trusted.
 */

import { ConsentRecordSchema, type ConsentRecord } from "@sancho/core";
import { CONSENT_KINDS, type ConsentKind } from "./consent";
import type { NoticeSnapshot } from "./notice";

export const CONSENT_EXPORT_SCHEMA = "consent-history-export-v1" as const;

export const CONSENT_STATUSES = [
  "granted",
  "declined",
  "withdrawn",
  "expired",
  "not_yet_granted",
  "invalid",
] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export interface ConsentEvaluation {
  readonly status: ConsentStatus;
  readonly usable: boolean;
}

function instant(value: string | Date): number | undefined {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * Evaluates one stored consent record for `kind` at `at`.
 *
 * Order matters: a withdrawn record denies even before its withdrawal instant
 * (permanent withdrawal); a declined record denies; a future grant is not yet
 * usable; expiry is evaluated against `at` and the expiry instant itself is
 * expired. Any malformed record or timestamp fails closed as `invalid`.
 */
export function evaluateConsentRecord(
  record: ConsentRecord,
  kind: ConsentKind,
  at: string | Date,
): ConsentEvaluation {
  const parsed = ConsentRecordSchema.safeParse(record);
  if (!parsed.success) return { status: "invalid", usable: false };
  const consent = parsed.data;
  const nowMs = instant(at);
  const recordedMs = instant(consent.recordedAtISO);
  if (nowMs === undefined || recordedMs === undefined) return { status: "invalid", usable: false };
  if (consent.kind !== kind) return { status: "invalid", usable: false };

  if (consent.withdrawnAtISO !== undefined) {
    const withdrawnMs = instant(consent.withdrawnAtISO);
    if (withdrawnMs === undefined) return { status: "invalid", usable: false };
    return { status: "withdrawn", usable: false };
  }
  if (!consent.granted) return { status: "declined", usable: false };
  if (recordedMs > nowMs) return { status: "not_yet_granted", usable: false };
  if (consent.expiresAtISO !== undefined) {
    const expiresMs = instant(consent.expiresAtISO);
    if (expiresMs === undefined) return { status: "invalid", usable: false };
    if (nowMs >= expiresMs) return { status: "expired", usable: false };
  }
  return { status: "granted", usable: true };
}

/** Latest record per kind in history order (later array entries win on equal timestamps). */
export function latestByKind(records: readonly ConsentRecord[]): Readonly<Partial<Record<ConsentKind, ConsentRecord>>> {
  const latest: Partial<Record<ConsentKind, ConsentRecord>> = {};
  for (const record of records) {
    if ((CONSENT_KINDS as readonly string[]).includes(record.kind)) {
      latest[record.kind] = record;
    }
  }
  return latest;
}

/** Full per-capability matrix at one instant; every declared kind has a decision. */
export function consentMatrix(
  records: readonly ConsentRecord[],
  at: string | Date,
): Readonly<Record<ConsentKind, ConsentEvaluation>> {
  const latest = latestByKind(records);
  return Object.fromEntries(
    CONSENT_KINDS.map((kind) => {
      const record = latest[kind];
      return [kind, record === undefined ? { status: "declined", usable: false } : evaluateConsentRecord(record, kind, at)];
    }),
  ) as Record<ConsentKind, ConsentEvaluation>;
}

/** True only when the latest record for `kind` is granted, unexpired and not withdrawn at `at`. */
export function canUseConsent(records: readonly ConsentRecord[], kind: ConsentKind, at: string | Date): boolean {
  return consentMatrix(records, at)[kind].usable;
}

export interface ConsentHistoryEntry {
  readonly record: ConsentRecord;
  readonly status: ConsentStatus;
  readonly usable: boolean;
}

function sortTime(record: ConsentRecord): number {
  const ms = Date.parse(record.recordedAtISO);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

/** Chronological history with the evaluated status at `at`; never drops a record. */
export function consentHistory(records: readonly ConsentRecord[], at: string | Date): readonly ConsentHistoryEntry[] {
  return records
    .map((record, index) => ({ record, index }))
    .sort((left, right) => sortTime(left.record) - sortTime(right.record) || left.index - right.index)
    .map(({ record }) => {
      const evaluation = evaluateConsentRecord(record, record.kind, at);
      return { record, status: evaluation.status, usable: evaluation.usable };
    });
}

/**
 * Allowlisted projection of a consent record for export. Extra properties
 * (for example a name, phone number or transcript attached by mistake) are
 * dropped, so an export can never leak PHI smuggled into a consent row.
 */
export interface ExportedConsentRecord {
  readonly id: string;
  readonly kind: ConsentKind;
  readonly granted: boolean;
  readonly recordedAtISO: string;
  readonly language: string;
  readonly textVersion?: string;
  readonly cloudProvider?: string;
  readonly expiresAtISO?: string;
  readonly withdrawnAtISO?: string;
}

export interface ConsentHistoryExport {
  readonly schema: typeof CONSENT_EXPORT_SCHEMA;
  readonly exportedAt: string;
  readonly noticeSnapshot?: NoticeSnapshot;
  readonly records: readonly ExportedConsentRecord[];
}

function projectConsent(record: ConsentRecord): ExportedConsentRecord | undefined {
  // Pick only the schema's fields before validating, so extra PHI-like keys on
  // a stored row are dropped instead of either leaking or voiding the export.
  const raw = record as unknown as Record<string, unknown>;
  const candidate = {
    id: raw.id,
    kind: raw.kind,
    granted: raw.granted,
    recordedAtISO: raw.recordedAtISO,
    language: raw.language,
    ...(raw.textVersion === undefined ? {} : { textVersion: raw.textVersion }),
    ...(raw.cloudProvider === undefined ? {} : { cloudProvider: raw.cloudProvider }),
    ...(raw.subjectId === undefined ? {} : { subjectId: raw.subjectId }),
    ...(raw.expiresAtISO === undefined ? {} : { expiresAtISO: raw.expiresAtISO }),
    ...(raw.withdrawnAtISO === undefined ? {} : { withdrawnAtISO: raw.withdrawnAtISO }),
  };
  const parsed = ConsentRecordSchema.safeParse(candidate);
  if (!parsed.success) return undefined;
  const consent = parsed.data;
  return {
    id: consent.id,
    kind: consent.kind,
    granted: consent.granted,
    recordedAtISO: consent.recordedAtISO,
    language: consent.language,
    ...(consent.textVersion === undefined ? {} : { textVersion: consent.textVersion }),
    ...(consent.cloudProvider === undefined ? {} : { cloudProvider: consent.cloudProvider }),
    ...(consent.expiresAtISO === undefined ? {} : { expiresAtISO: consent.expiresAtISO }),
    ...(consent.withdrawnAtISO === undefined ? {} : { withdrawnAtISO: consent.withdrawnAtISO }),
  };
}

export interface ConsentExportOptions {
  readonly exportedAt?: string | Date;
  readonly noticeSnapshot?: NoticeSnapshot;
}

/** Builds the export object: schema, export time, optional notice snapshot and allowlisted records. */
export function buildConsentHistoryExport(
  records: readonly ConsentRecord[],
  options: ConsentExportOptions = {},
): ConsentHistoryExport {
  const exportedAtDate = options.exportedAt ?? new Date();
  const exportedAt =
    exportedAtDate instanceof Date ? exportedAtDate.toISOString() : new Date(exportedAtDate).toISOString();
  const projected = records
    .map(projectConsent)
    .filter((record): record is ExportedConsentRecord => record !== undefined)
    .sort((left, right) => Date.parse(left.recordedAtISO) - Date.parse(right.recordedAtISO));
  return {
    schema: CONSENT_EXPORT_SCHEMA,
    exportedAt,
    ...(options.noticeSnapshot === undefined ? {} : { noticeSnapshot: options.noticeSnapshot }),
    records: projected,
  };
}

export function serializeConsentHistoryExport(
  records: readonly ConsentRecord[],
  options: ConsentExportOptions = {},
): string {
  return JSON.stringify(buildConsentHistoryExport(records, options), null, 2);
}
