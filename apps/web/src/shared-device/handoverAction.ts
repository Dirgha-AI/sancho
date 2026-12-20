/**
 * Handover performed from the locked screen.
 *
 * The UI is eager; the session/audit code it needs (zod schemas, `@noble/hashes`,
 * the audit chain) is loaded on the click. A failed load returns `load_failed`
 * and writes nothing, so the device stays locked: the lazy boundary can only
 * ever add a working path, never skip the check.
 */

import type { StorageLike } from "./gateState";

type SessionModule = Pick<
  typeof import("./session"),
  "handoverSharedDevice" | "lockSharedDevice" | "subjectRefForCode"
>;
type AuditModule = Pick<typeof import("./audit"), "appendSharedDeviceAudit">;
export type HandoverModules = SessionModule & AuditModule;

const loadModules = async (): Promise<HandoverModules> => {
  const [session, audit] = await Promise.all([import("./session"), import("./audit")]);
  return {
    handoverSharedDevice: session.handoverSharedDevice,
    lockSharedDevice: session.lockSharedDevice,
    subjectRefForCode: session.subjectRefForCode,
    appendSharedDeviceAudit: audit.appendSharedDeviceAudit,
  };
};

export type HandoverOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "load_failed" | "invalid_code" | "handover_failed" };

export async function completeHandover(input: {
  readonly storage: StorageLike | undefined;
  readonly code: string;
  readonly nowISO: string;
  /** Injected in tests to prove a rejected chunk keeps the device locked. */
  readonly load?: () => Promise<HandoverModules>;
}): Promise<HandoverOutcome> {
  const code = input.code.trim();
  if (code === "") return { ok: false, reason: "invalid_code" };

  let modules: HandoverModules;
  try {
    modules = await (input.load ?? loadModules)();
  } catch {
    return { ok: false, reason: "load_failed" };
  }

  try {
    const subjectId = modules.subjectRefForCode(code);
    const result = modules.handoverSharedDevice({
      storage: input.storage,
      nextSubjectId: subjectId,
      nowISO: input.nowISO,
    });
    if (!result.ok) return { ok: false, reason: "handover_failed" };
    try {
      modules.appendSharedDeviceAudit(input.storage, {
        action: "handover_completed",
        actorRef: subjectId,
        atISO: input.nowISO,
        metadata: {
          previous_subject_cleared: true,
          locked: true,
          epoch: result.state.session.epoch,
        },
      });
    } catch {
      // No audit row means no proof of handover: re-lock instead of continuing.
      modules.lockSharedDevice({ storage: input.storage, nowISO: input.nowISO });
      return { ok: false, reason: "handover_failed" };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "handover_failed" };
  }
}
