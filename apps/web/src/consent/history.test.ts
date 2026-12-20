import type { ConsentRecord } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { makeConsent, withdraw, type ConsentKind } from "./consent";
import {
  CONSENT_EXPORT_SCHEMA,
  buildConsentHistoryExport,
  canUseConsent,
  consentHistory,
  consentMatrix,
  evaluateConsentRecord,
  serializeConsentHistoryExport,
} from "./history";
import { NOTICE_VERSION, createNoticeSnapshot } from "./notice";

const ID = "10000000-0000-4000-8000-000000000001";
const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-03-01T00:00:00.000Z";
const EXPIRES = "2026-06-01T00:00:00.000Z";

function record(overrides: Partial<ConsentRecord> = {}): ConsentRecord {
  return {
    id: ID,
    kind: "microphone",
    granted: true,
    recordedAtISO: T0,
    language: "en",
    textVersion: NOTICE_VERSION,
    ...overrides,
  };
}

describe("consent decline / withdraw / expiry matrix", () => {
  it("allows a granted, unexpired record inside its window", () => {
    expect(evaluateConsentRecord(record({ expiresAtISO: EXPIRES }), "microphone", T1)).toEqual({
      status: "granted",
      usable: true,
    });
  });

  it("treats a declined record as not usable", () => {
    expect(evaluateConsentRecord(record({ granted: false }), "microphone", T1)).toEqual({
      status: "declined",
      usable: false,
    });
  });

  it("treats withdrawal as permanent, even for an instant before the withdrawal time", () => {
    const withdrawn = record({ withdrawnAtISO: "2026-02-01T00:00:00.000Z" });
    expect(evaluateConsentRecord(withdrawn, "microphone", T1)).toEqual({ status: "withdrawn", usable: false });
    expect(evaluateConsentRecord(withdrawn, "microphone", "2026-01-15T00:00:00.000Z")).toEqual({
      status: "withdrawn",
      usable: false,
    });
  });

  it("denies at and after the expiry instant and allows one millisecond before", () => {
    const expiring = record({ expiresAtISO: EXPIRES });
    expect(evaluateConsentRecord(expiring, "microphone", "2026-05-31T23:59:59.999Z")).toEqual({
      status: "granted",
      usable: true,
    });
    expect(evaluateConsentRecord(expiring, "microphone", EXPIRES)).toEqual({ status: "expired", usable: false });
    expect(evaluateConsentRecord(expiring, "microphone", "2026-07-01T00:00:00.000Z")).toEqual({
      status: "expired",
      usable: false,
    });
  });

  it("denies a future grant as not yet usable", () => {
    expect(evaluateConsentRecord(record({ recordedAtISO: "2026-04-01T00:00:00.000Z" }), "microphone", T1)).toEqual({
      status: "not_yet_granted",
      usable: false,
    });
  });

  it("fails closed on malformed records, timestamps and wrong kinds", () => {
    expect(evaluateConsentRecord(record({ recordedAtISO: "yesterday" }), "microphone", T1)).toEqual({
      status: "invalid",
      usable: false,
    });
    expect(evaluateConsentRecord(record({ expiresAtISO: "not-a-date" }), "microphone", T1)).toEqual({
      status: "invalid",
      usable: false,
    });
    expect(evaluateConsentRecord(record({ id: "not-a-uuid" }), "microphone", T1)).toEqual({
      status: "invalid",
      usable: false,
    });
    expect(evaluateConsentRecord(record({ kind: "camera" }), "microphone", T1)).toEqual({
      status: "invalid",
      usable: false,
    });
    expect(evaluateConsentRecord(record(), "microphone", "bad-instant")).toEqual({
      status: "invalid",
      usable: false,
    });
  });

  it("builds a full matrix for every declared kind and uses the latest record", () => {
    const kinds: readonly ConsentKind[] = ["microphone", "camera", "cloud_processing"];
    const records: ConsentRecord[] = [
      record({ kind: "microphone", granted: true }),
      record({ id: "10000000-0000-4000-8000-000000000002", kind: "microphone", granted: false }),
      record({ id: "10000000-0000-4000-8000-000000000003", kind: "camera", granted: true, expiresAtISO: "2026-02-01T00:00:00.000Z" }),
    ];
    const matrix = consentMatrix(records, T1);
    expect(Object.keys(matrix).sort()).toEqual([...kinds].sort());
    expect(matrix.microphone).toEqual({ status: "declined", usable: false });
    expect(matrix.camera).toEqual({ status: "expired", usable: false });
    expect(matrix.cloud_processing).toEqual({ status: "declined", usable: false });
    expect(canUseConsent(records, "microphone", T1)).toBe(false);
    expect(canUseConsent(records, "cloud_processing", T1)).toBe(false);
  });

  it("allows cloud processing only when its latest record is active", () => {
    const records = [record({ kind: "cloud_processing", cloudProvider: "DEMO_MODE" })];
    expect(canUseConsent(records, "cloud_processing", T1)).toBe(true);
    expect(canUseConsent([...records, withdraw("cloud_processing", "en", new Date(T1))], "cloud_processing", T1)).toBe(false);
  });
});

describe("consent history and withdrawal", () => {
  it("returns chronological history with evaluated status and never drops records", () => {
    const records = [
      record({ id: "10000000-0000-4000-8000-000000000002", recordedAtISO: "2026-02-01T00:00:00.000Z", granted: false }),
      record({ id: ID, recordedAtISO: T0, granted: true }),
    ];
    const history = consentHistory(records, T1);
    expect(history.map((entry) => entry.record.id)).toEqual([ID, "10000000-0000-4000-8000-000000000002"]);
    expect(history.map((entry) => entry.status)).toEqual(["granted", "declined"]);
  });

  it("records withdrawal with the notice version and a withdrawal timestamp", () => {
    const withdrawn = withdraw("microphone", "hi", new Date(T1));
    expect(withdrawn.granted).toBe(false);
    expect(withdrawn.withdrawnAtISO).toBe(T1);
    expect(withdrawn.textVersion).toBe(NOTICE_VERSION);
    expect(evaluateConsentRecord(withdrawn, "microphone", "2026-03-02T00:00:00.000Z").status).toBe("withdrawn");
  });

  it("mints a grant with the current notice version", () => {
    const granted = makeConsent("camera", true, "ta");
    expect(granted.textVersion).toBe(NOTICE_VERSION);
    expect(evaluateConsentRecord(granted, "camera", new Date(Date.parse(granted.recordedAtISO) + 1000)).status).toBe(
      "granted",
    );
  });
});

describe("consent history export", () => {
  it("exports allowlisted metadata with the notice snapshot and drops injected PHI", () => {
    const polluted = {
      ...record({ kind: "cloud_processing", cloudProvider: "DEMO_MODE" }),
      patientName: "SYNTH-PATIENT-NAME",
      phone: "SYNTH-PHONE-9876543210",
      transcript: "SYNTH-TRANSCRIPT",
      aadhaar: "1234 5678 9012",
    } as unknown as ConsentRecord;
    const snapshot = createNoticeSnapshot("en", new Date(T1));
    const exported = buildConsentHistoryExport([polluted], { exportedAt: T1, noticeSnapshot: snapshot });
    expect(exported.schema).toBe(CONSENT_EXPORT_SCHEMA);
    expect(exported.exportedAt).toBe(T1);
    expect(exported.noticeSnapshot?.noticeVersion).toBe(NOTICE_VERSION);
    expect(exported.records).toEqual([
      {
        id: ID,
        kind: "cloud_processing",
        granted: true,
        recordedAtISO: T0,
        language: "en",
        textVersion: NOTICE_VERSION,
        cloudProvider: "DEMO_MODE",
      },
    ]);
    const text = serializeConsentHistoryExport([polluted], { exportedAt: T1, noticeSnapshot: snapshot });
    expect(text).not.toContain("SYNTH-");
    expect(text).not.toContain("1234 5678 9012");
    expect(JSON.parse(text)).toMatchObject({ schema: CONSENT_EXPORT_SCHEMA });
  });

  it("omits malformed rows and sorts valid rows by recorded time", () => {
    const later = record({ id: "10000000-0000-4000-8000-000000000002", recordedAtISO: T1 });
    const earlier = record();
    const malformed = record({ id: "bad-id" });
    const exported = buildConsentHistoryExport([later, malformed, earlier], { exportedAt: T1 });
    expect(exported.records.map((item) => item.id)).toEqual([ID, "10000000-0000-4000-8000-000000000002"]);
  });
});
