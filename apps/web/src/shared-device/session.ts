import {
  DeviceProfile,
  DeviceSession,
  assertSessionSubject,
  createDeviceProfile,
  createDeviceSession,
  handoverSession,
  lockDeviceSession,
  type DeviceSessionRole,
  type SessionAccessDecision,
} from "@sancho/core";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  SHARED_DEVICE_CHANGE_EVENT,
  SHARED_DEVICE_STORAGE_KEY,
  type StorageLike,
} from "./gateState";

// The key, the change event and the storage shape live in the eager gate so the
// gate can read them without pulling zod or @noble/hashes into first paint.
export { SHARED_DEVICE_STORAGE_KEY, SHARED_DEVICE_CHANGE_EVENT };
export type { StorageLike };

export interface SharedDeviceState {
  readonly profile: DeviceProfile;
  readonly session: DeviceSession;
  /** Opaque hashes of subjects that have ever had a local partition on this device. */
  readonly subjectKeys: readonly string[];
}

export class SharedDeviceLockedError extends Error {
  constructor() {
    super("shared_device_locked");
    this.name = "SharedDeviceLockedError";
  }
}

const encoder = new TextEncoder();

/** Opaque hash for a subject code so raw names/codes never enter storage keys or audit rows. */
export function subjectRefForCode(subjectCode: string): string {
  return bytesToHex(sha256(encoder.encode(`sancho.shared-device.subject.v1:${subjectCode.trim()}`)));
}

/** Per-subject Dexie database name; hashing keeps the name free of identifiers. */
export function subjectDbName(subjectId: string): string {
  return `sancho.subject.${subjectRefForCode(subjectId).slice(0, 40)}`;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function parseSharedDeviceState(raw: string | null | undefined): SharedDeviceState | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const profile = DeviceProfile.safeParse(value.profile);
    const session = DeviceSession.safeParse(value.session);
    if (!profile.success || !session.success) return null;
    if (profile.data.deviceId !== session.data.deviceId) return null;
    const subjectKeys = isStringArray(value.subjectKeys) ? value.subjectKeys : [];
    return { profile: profile.data, session: session.data, subjectKeys: [...new Set(subjectKeys)] };
  } catch {
    return null;
  }
}

export function readSharedDeviceState(storage: StorageLike | undefined): SharedDeviceState | null {
  if (storage === undefined) return null;
  try {
    return parseSharedDeviceState(storage.getItem(SHARED_DEVICE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function notifyChange(): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new Event(SHARED_DEVICE_CHANGE_EVENT));
  }
}

export function writeSharedDeviceState(storage: StorageLike | undefined, state: SharedDeviceState): void {
  if (storage === undefined) return;
  try {
    storage.setItem(SHARED_DEVICE_STORAGE_KEY, JSON.stringify(state));
    notifyChange();
  } catch {
    // Storage unavailable: the caller keeps in-memory state for this mount.
  }
}

export function clearSharedDeviceState(storage: StorageLike | undefined): void {
  if (storage === undefined) return;
  try {
    storage.removeItem(SHARED_DEVICE_STORAGE_KEY);
    notifyChange();
  } catch {
    // Ignore restricted storage access.
  }
}

function addSubjectKey(state: SharedDeviceState, subjectId: string): readonly string[] {
  const key = subjectRefForCode(subjectId);
  return state.subjectKeys.includes(key) ? state.subjectKeys : [...state.subjectKeys, key];
}

export function startSharedDevice(input: {
  readonly storage: StorageLike | undefined;
  readonly label: string;
  readonly subjectId: string;
  readonly lockAfterMinutes?: number;
  readonly nowISO: string;
  readonly role?: DeviceSessionRole;
}): SharedDeviceState {
  const profile = createDeviceProfile(
    { label: input.label, shared: true, lockAfterMinutes: input.lockAfterMinutes ?? 5 },
    input.nowISO,
  );
  const session = createDeviceSession(profile, input.subjectId, input.nowISO, { role: input.role ?? "patient" });
  const state: SharedDeviceState = {
    profile,
    session,
    subjectKeys: [subjectRefForCode(input.subjectId)],
  };
  writeSharedDeviceState(input.storage, state);
  return state;
}

export function lockSharedDevice(input: {
  readonly storage: StorageLike | undefined;
  readonly nowISO: string;
}): SharedDeviceState | null {
  const current = readSharedDeviceState(input.storage);
  if (current === null) return null;
  const state: SharedDeviceState = {
    ...current,
    session: lockDeviceSession(current.session, input.nowISO),
  };
  writeSharedDeviceState(input.storage, state);
  return state;
}

export type SharedHandoverResult =
  | { readonly ok: true; readonly state: SharedDeviceState }
  | { readonly ok: false; readonly reason: "no_device" | "session_not_locked" | "subject_required" };

export function handoverSharedDevice(input: {
  readonly storage: StorageLike | undefined;
  readonly nextSubjectId: string;
  readonly nowISO: string;
  readonly role?: DeviceSessionRole;
}): SharedHandoverResult {
  const current = readSharedDeviceState(input.storage);
  if (current === null) return { ok: false, reason: "no_device" };
  const next = handoverSession(current.session, input.nextSubjectId, input.nowISO, {
    role: input.role ?? "patient",
  });
  if (!next.ok) return next;
  const state: SharedDeviceState = {
    profile: current.profile,
    session: next.session,
    subjectKeys: addSubjectKey(current, input.nextSubjectId),
  };
  writeSharedDeviceState(input.storage, state);
  return { ok: true, state };
}

/** True only when the active session is unlocked and bound to this subject. */
export function sessionAllowsSubject(session: DeviceSession, subjectId: string): boolean {
  return assertSessionSubject(session, subjectId).allowed;
}

export function requireSessionSubject(session: DeviceSession, subjectId: string): void {
  const decision: SessionAccessDecision = assertSessionSubject(session, subjectId);
  if (!decision.allowed) throw new SharedDeviceLockedError();
}

/**
 * The Dexie database name for the active shared-device session, or null when no
 * shared-device profile exists (legacy single-device database). A locked session
 * fails closed instead of falling back to the legacy database.
 */
export function activeLocalDbName(storage: StorageLike | undefined): string | null {
  const state = readSharedDeviceState(storage);
  if (state === null) return null;
  if (state.session.locked || state.session.activeSubjectId === null) throw new SharedDeviceLockedError();
  return subjectDbName(state.session.activeSubjectId);
}

/** Every per-subject database name recorded on this device (for delete-all / device reset). */
export function knownSubjectDbNames(storage: StorageLike | undefined): readonly string[] {
  const state = readSharedDeviceState(storage);
  if (state === null) return [];
  return state.subjectKeys.map((key) => `sancho.subject.${key.slice(0, 40)}`);
}
