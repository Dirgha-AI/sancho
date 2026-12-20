import { createUuidV4 } from "../case/ids.js";
import { NonEmpty } from "../case/primitives.js";
import { DeviceProfile, DeviceSession, type DeviceSessionRole } from "./schemas.js";

export type SessionAccessReason = "allowed" | "locked" | "no_subject" | "subject_mismatch";

export interface SessionAccessDecision {
  readonly allowed: boolean;
  readonly reason: SessionAccessReason;
}

export type HandoverResult =
  | { readonly ok: true; readonly session: DeviceSession }
  | { readonly ok: false; readonly reason: "session_not_locked" | "subject_required" };

export function createDeviceProfile(
  input: { readonly deviceId?: string; readonly label: string; readonly shared?: boolean; readonly lockAfterMinutes?: number },
  nowISO: string,
): DeviceProfile {
  return DeviceProfile.parse({
    deviceId: input.deviceId ?? createUuidV4(),
    label: input.label,
    shared: input.shared ?? true,
    lockAfterMinutes: input.lockAfterMinutes ?? 5,
    createdAtISO: nowISO,
  });
}

export function createDeviceSession(
  profile: DeviceProfile,
  subjectId: string,
  nowISO: string,
  options: { readonly role?: DeviceSessionRole; readonly sessionId?: string } = {},
): DeviceSession {
  const parsedProfile = DeviceProfile.parse(profile);
  return DeviceSession.parse({
    deviceId: parsedProfile.deviceId,
    sessionId: options.sessionId ?? createUuidV4(),
    activeSubjectId: subjectId,
    role: options.role ?? "patient",
    locked: false,
    epoch: 1,
    updatedAtISO: nowISO,
  });
}

/** Locking clears the active subject and advances the epoch. Idempotent on an already locked session. */
export function lockDeviceSession(session: DeviceSession, nowISO: string): DeviceSession {
  const parsed = DeviceSession.parse(session);
  if (parsed.locked) return parsed;
  return DeviceSession.parse({
    ...parsed,
    activeSubjectId: null,
    locked: true,
    epoch: parsed.epoch + 1,
    updatedAtISO: nowISO,
  });
}

/**
 * Handover requires the previous session to be locked first. The returned session
 * has a fresh id/epoch and only the next subject bound; the previous subject's
 * scope is never carried forward.
 */
export function handoverSession(
  session: DeviceSession,
  nextSubjectId: string,
  nowISO: string,
  options: { readonly role?: DeviceSessionRole; readonly sessionId?: string } = {},
): HandoverResult {
  const parsed = DeviceSession.parse(session);
  if (!parsed.locked || parsed.activeSubjectId !== null) {
    return { ok: false, reason: "session_not_locked" };
  }
  if (!NonEmpty.safeParse(nextSubjectId).success) {
    return { ok: false, reason: "subject_required" };
  }
  const next = DeviceSession.parse({
    deviceId: parsed.deviceId,
    sessionId: options.sessionId ?? createUuidV4(),
    activeSubjectId: nextSubjectId,
    role: options.role ?? "patient",
    locked: false,
    epoch: parsed.epoch + 1,
    updatedAtISO: nowISO,
  });
  return { ok: true, session: next };
}

/** True when a session has been idle for at least its profile's lock timeout. */
export function shouldAutoLock(
  profile: Pick<DeviceProfile, "lockAfterMinutes">,
  lastActiveAtISO: string,
  nowISO: string,
): boolean {
  const last = Date.parse(lastActiveAtISO);
  const now = Date.parse(nowISO);
  if (!Number.isFinite(last) || !Number.isFinite(now) || profile.lockAfterMinutes <= 0) return false;
  return now - last >= profile.lockAfterMinutes * 60_000;
}

export function assertSessionSubject(session: DeviceSession, subjectId: string): SessionAccessDecision {
  if (session.locked) return { allowed: false, reason: "locked" };
  if (session.activeSubjectId === null) return { allowed: false, reason: "no_subject" };
  if (session.activeSubjectId !== subjectId) return { allowed: false, reason: "subject_mismatch" };
  return { allowed: true, reason: "allowed" };
}

/** Fail-closed check for a stored record bound to a subject. Missing binding never matches. */
export function assertRecordAccess(
  session: DeviceSession,
  recordSubjectId: string | undefined,
): SessionAccessDecision {
  if (session.locked) return { allowed: false, reason: "locked" };
  if (session.activeSubjectId === null) return { allowed: false, reason: "no_subject" };
  if (recordSubjectId === undefined || recordSubjectId !== session.activeSubjectId) {
    return { allowed: false, reason: "subject_mismatch" };
  }
  return { allowed: true, reason: "allowed" };
}

/** Filters records to those explicitly bound to the active session subject. */
export function filterSubjectRecords<T extends { readonly subjectId?: string }>(
  session: DeviceSession,
  records: readonly T[],
): readonly T[] {
  if (session.locked || session.activeSubjectId === null) return [];
  return records.filter((record) => record.subjectId === session.activeSubjectId);
}
