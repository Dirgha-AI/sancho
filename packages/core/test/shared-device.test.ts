import { describe, expect, it } from "vitest";
import {
  CaregiverProxyConsent,
  DeviceProfile,
  DeviceSession,
  MinorConsent,
  assertRecordAccess,
  assertSessionSubject,
  createDeviceProfile,
  createDeviceSession,
  createSharedDeviceAuditEvent,
  createUuidV4,
  evaluateCaregiverProxy,
  evaluateMinorConsent,
  filterSubjectRecords,
  handoverSession,
  lockDeviceSession,
  shouldAutoLock,
} from "../src/index.js";

const NOW = "2026-12-19T10:00:00.000Z";
const LATER = "2026-12-19T10:05:00.000Z";

function sessionFor(subjectId = "synthetic-patient-a") {
  const profile = createDeviceProfile({ label: "Synthetic shared phone", lockAfterMinutes: 5 }, NOW);
  return { profile, session: createDeviceSession(profile, subjectId, NOW, { role: "patient" }) };
}

describe("device profile and session lock", () => {
  it("creates a validated profile and unlocked session bound to one subject", () => {
    const { profile, session } = sessionFor();
    expect(DeviceProfile.parse(profile).shared).toBe(true);
    expect(session.locked).toBe(false);
    expect(session.activeSubjectId).toBe("synthetic-patient-a");
    expect(session.epoch).toBe(1);
  });

  it("locks by clearing the active subject and advancing the epoch; locking twice is idempotent", () => {
    const { session } = sessionFor();
    const locked = lockDeviceSession(session, LATER);
    expect(locked.locked).toBe(true);
    expect(locked.activeSubjectId).toBeNull();
    expect(locked.epoch).toBe(2);
    expect(lockDeviceSession(locked, LATER)).toEqual(locked);
    expect(() => DeviceSession.parse({ ...locked, activeSubjectId: "synthetic-patient-a" })).toThrow();
  });

  it("refuses to auto-lock when the timeout is zero or the clock is not past the limit", () => {
    expect(shouldAutoLock({ lockAfterMinutes: 5 }, NOW, "2026-12-19T10:04:59.999Z")).toBe(false);
    expect(shouldAutoLock({ lockAfterMinutes: 5 }, NOW, LATER)).toBe(true);
    expect(shouldAutoLock({ lockAfterMinutes: 0 }, NOW, "2026-12-20T10:00:00.000Z")).toBe(false);
  });
});

describe("handover state machine", () => {
  it("refuses handover until the previous session is locked", () => {
    const { session } = sessionFor();
    expect(handoverSession(session, "synthetic-patient-b", LATER)).toEqual({
      ok: false,
      reason: "session_not_locked",
    });
  });

  it("hands over locked A to B with a fresh session id and epoch, and B cannot access A", () => {
    const { session: a } = sessionFor("synthetic-patient-a");
    const locked = lockDeviceSession(a, LATER);
    const handover = handoverSession(locked, "synthetic-patient-b", LATER, { role: "patient" });
    expect(handover.ok).toBe(true);
    if (!handover.ok) return;
    const b = handover.session;
    expect(b.sessionId).not.toBe(a.sessionId);
    expect(b.epoch).toBe(3);
    expect(b.locked).toBe(false);
    expect(b.activeSubjectId).toBe("synthetic-patient-b");

    expect(assertSessionSubject(b, "synthetic-patient-b")).toEqual({ allowed: true, reason: "allowed" });
    expect(assertSessionSubject(b, "synthetic-patient-a")).toEqual({
      allowed: false,
      reason: "subject_mismatch",
    });
    expect(assertSessionSubject(locked, "synthetic-patient-a")).toEqual({ allowed: false, reason: "locked" });
  });

  it("refuses blank next subjects and filters records strictly by active subject", () => {
    const { session } = sessionFor("synthetic-patient-a");
    const locked = lockDeviceSession(session, LATER);
    expect(handoverSession(locked, "   ", LATER)).toEqual({ ok: false, reason: "subject_required" });
    const handover = handoverSession(locked, "synthetic-patient-b", LATER);
    expect(handover.ok).toBe(true);
    if (!handover.ok) return;
    const records = [
      { id: "case-a", subjectId: "synthetic-patient-a" },
      { id: "case-b", subjectId: "synthetic-patient-b" },
      { id: "case-unbound" },
    ];
    expect(filterSubjectRecords(handover.session, records).map((record) => record.id)).toEqual(["case-b"]);
    expect(assertRecordAccess(handover.session, "synthetic-patient-a").allowed).toBe(false);
    expect(assertRecordAccess(handover.session, undefined).allowed).toBe(false);
    expect(assertRecordAccess(handover.session, "synthetic-patient-b").allowed).toBe(true);
  });
});

describe("caregiver proxy and minor consent flags", () => {
  const subject = "synthetic-patient";
  const caregiver = "synthetic-caregiver";

  function proxy(overrides: Record<string, unknown> = {}) {
    return CaregiverProxyConsent.parse({
      consentId: createUuidV4(),
      caregiverId: caregiver,
      subjectId: subject,
      scope: "care_proxy",
      explicitConsent: true,
      grantedBySubject: true,
      grantedAtISO: NOW,
      ...overrides,
    });
  }

  it("allows a caregiver proxy only with explicit subject-granted consent", () => {
    const at = { caregiverId: caregiver, subjectId: subject, atISO: LATER };
    expect(evaluateCaregiverProxy(proxy(), at)).toEqual({ allowed: true, reason: "allowed" });
    expect(evaluateCaregiverProxy(proxy({ explicitConsent: false }), at)).toEqual({
      allowed: false,
      reason: "not_explicit",
    });
    expect(evaluateCaregiverProxy(proxy({ grantedBySubject: false }), at)).toEqual({
      allowed: false,
      reason: "not_granted_by_subject",
    });
    expect(evaluateCaregiverProxy(proxy(), { ...at, caregiverId: "other" }).reason).toBe("caregiver_mismatch");
    expect(evaluateCaregiverProxy(proxy(), { ...at, subjectId: "other" }).reason).toBe("subject_mismatch");
    expect(evaluateCaregiverProxy(proxy({ revokedAtISO: LATER }), at).reason).toBe("revoked");
    expect(evaluateCaregiverProxy(proxy({ expiresAtISO: LATER }), at).reason).toBe("expired");
  });

  function minor(overrides: Record<string, unknown> = {}) {
    return MinorConsent.parse({
      consentId: createUuidV4(),
      subjectId: "synthetic-minor",
      guardianId: "synthetic-guardian",
      dateOfBirth: "2015-06-01",
      guardianConsent: true,
      minorAssent: true,
      explicitConsent: true,
      recordedAtISO: NOW,
      ...overrides,
    });
  }

  it("allows minor proxy only with explicit guardian consent and assent while still a minor", () => {
    const at = { guardianId: "synthetic-guardian", subjectId: "synthetic-minor", atISO: LATER };
    expect(evaluateMinorConsent(minor(), at)).toEqual({ allowed: true, reason: "allowed" });
    expect(evaluateMinorConsent(minor({ explicitConsent: false }), at).reason).toBe("not_explicit");
    expect(evaluateMinorConsent(minor({ guardianConsent: false }), at).reason).toBe("guardian_consent_missing");
    expect(evaluateMinorConsent(minor({ minorAssent: false }), at).reason).toBe("minor_assent_missing");
    expect(evaluateMinorConsent(minor(), { ...at, guardianId: "other" }).reason).toBe("guardian_mismatch");
    expect(evaluateMinorConsent(minor(), { ...at, subjectId: "other" }).reason).toBe("subject_mismatch");
  });

  it("ends guardian access exactly at the 18th birthday boundary", () => {
    const record = minor({ dateOfBirth: "2008-12-19" });
    const at = { guardianId: "synthetic-guardian", subjectId: "synthetic-minor" };
    expect(evaluateMinorConsent(record, { ...at, atISO: "2026-12-18T23:59:59.000Z" }).allowed).toBe(true);
    expect(evaluateMinorConsent(record, { ...at, atISO: "2026-12-19T00:00:00.000Z" })).toEqual({
      allowed: false,
      reason: "adult_self_only",
    });
  });
});

describe("shared-device audit builder", () => {
  it("accepts structural metadata and rejects free text or bad keys", () => {
    const event = createSharedDeviceAuditEvent({
      action: "handover_completed",
      actorRef: "a".repeat(64),
      atISO: NOW,
      metadata: { previous_subject_wiped: true, case_count: 0 },
    });
    expect(event.action).toBe("handover_completed");
    expect(event.metadata).toEqual({ previous_subject_wiped: true, case_count: 0 });
    expect(() =>
      createSharedDeviceAuditEvent({
        action: "subject_access",
        actorRef: "a".repeat(64),
        atISO: NOW,
        metadata: { "Bad-Key": true },
      }),
    ).toThrow();
    expect(() =>
      createSharedDeviceAuditEvent({
        action: "subject_access",
        actorRef: "a".repeat(64),
        atISO: NOW,
        metadata: { transcript: "synthetic" as unknown as boolean },
      }),
    ).toThrow();
  });
});
