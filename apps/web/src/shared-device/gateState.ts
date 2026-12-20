/**
 * The eager, dependency-free half of the shared-device security gate.
 *
 * The gate has to decide whether any patient surface may render *before* the
 * lock screen, the local store, the export path or the recorder are downloaded.
 * That decision therefore cannot use zod, `@noble/hashes` or `@sancho/core`:
 * reading two fields out of localStorage is all it needs.
 *
 * The reader is deliberately fail-closed. Anything it cannot positively read as
 * "no shared-device profile" or "unlocked with an active subject" is reported as
 * `indeterminate`, and the gate treats that exactly like `locked` — it never
 * falls through to the app content.
 */

export const SHARED_DEVICE_STORAGE_KEY = "sancho.sharedDevice.v1";
export const SHARED_DEVICE_CHANGE_EVENT = "sancho-shared-device-change";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type GateDegradedReason = "unreadable" | "malformed" | "no_subject";

export type GateState =
  | { readonly kind: "no_device" }
  | { readonly kind: "locked" }
  | { readonly kind: "unlocked"; readonly activeSubjectId: string }
  | { readonly kind: "indeterminate"; readonly reason: GateDegradedReason };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Pure parse of the raw storage string. Kept free of validation libraries on
 * purpose: the authoritative schema check still happens in `session.ts`, but
 * only after the gate has already decided that no locked surface may render.
 */
export function parseGateState(raw: string | null | undefined): GateState {
  if (raw === null || raw === undefined || raw.trim() === "") return { kind: "no_device" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "indeterminate", reason: "malformed" };
  }
  if (!isRecord(parsed)) return { kind: "indeterminate", reason: "malformed" };
  const session = parsed.session;
  if (!isRecord(session)) return { kind: "indeterminate", reason: "malformed" };
  if (typeof session.locked !== "boolean") return { kind: "indeterminate", reason: "malformed" };
  if (session.locked) return { kind: "locked" };
  const subject = session.activeSubjectId;
  if (typeof subject !== "string" || subject.trim() === "") {
    // An "unlocked" record with no bound subject is not a session we understand.
    return { kind: "indeterminate", reason: "no_subject" };
  }
  return { kind: "unlocked", activeSubjectId: subject };
}

export function readGateState(storage: StorageLike | undefined): GateState {
  if (storage === undefined) return { kind: "no_device" };
  let raw: string | null;
  try {
    raw = storage.getItem(SHARED_DEVICE_STORAGE_KEY);
  } catch {
    // Storage exists but refuses to be read: we cannot tell "no profile" from
    // "locked profile", so we lock rather than guess.
    return { kind: "indeterminate", reason: "unreadable" };
  }
  return parseGateState(raw);
}

/** The only states in which app content may be constructed. */
export function gateAllowsContent(state: GateState): boolean {
  return state.kind === "no_device" || state.kind === "unlocked";
}
