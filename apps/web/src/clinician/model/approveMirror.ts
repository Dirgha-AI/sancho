/**
 * Approve-by-voice mirror state machine (clinician inbox PR2, pure).
 *
 * Rule (design §3): a spoken intent only creates a *pending* action.
 * Confirmation counts as the signing step only after the read-back
 * mirror has been presented to its END (`mirrorCompleted` event, via
 * the played path or the explicit "I have read it" path — recorded
 * distinctly). A confirm arriving earlier is ignored (typed outcome,
 * state unchanged), never inferred. The intent is bound to
 * `{caseId, caseVersion, actionPayloadHash}`: a confirm against a
 * changed case version (or a different payload hash) is refused as
 * stale. Intents expire after a TTL (default 120 s, documented) on the
 * injected clock — no wall-clock reads inside transitions.
 */

export const DEFAULT_MIRROR_TTL_MS = 120_000;

export interface ApprovalIntent {
  readonly caseId: string;
  readonly caseVersion: string;
  readonly actionLabel: string;
  readonly actionPayloadHash: string;
  readonly createdAtMs: number;
}

export type MirrorPath = "played" | "read";
export type ConfirmVia = "voice" | "tap";

export type ApproveMirrorState =
  | { readonly status: "idle" }
  | { readonly status: "mirroring"; readonly intent: ApprovalIntent }
  | { readonly status: "mirrored"; readonly intent: ApprovalIntent; readonly mirrorPath: MirrorPath }
  | {
      readonly status: "confirmed";
      readonly intent: ApprovalIntent;
      readonly mirrorPath: MirrorPath;
      readonly via: ConfirmVia;
      readonly confirmedAtMs: number;
    }
  | { readonly status: "expired"; readonly intent: ApprovalIntent }
  | { readonly status: "abandoned"; readonly intent: ApprovalIntent | null };

export type ApproveMirrorEffect =
  | "intent_recorded"
  | "mirror_completed"
  | "confirmed"
  | "ignored_confirm_before_mirror"
  | "refused_stale_version"
  | "refused_stale_payload"
  | "expired"
  | "abandoned"
  | "reset"
  | "noop";

export interface ApproveMirrorResult {
  readonly state: ApproveMirrorState;
  readonly effect: ApproveMirrorEffect;
}

export type ApproveMirrorEvent =
  | {
      readonly type: "intentSpoken";
      readonly intent: Omit<ApprovalIntent, "actionPayloadHash" | "createdAtMs"> & {
        readonly actionPayloadHash?: string;
      };
      readonly nowMs: number;
    }
  | { readonly type: "mirrorCompleted"; readonly path: MirrorPath; readonly nowMs: number }
  | {
      readonly type: "confirm";
      readonly via: ConfirmVia;
      readonly nowMs: number;
      /** Case version at confirm time; mismatch with the intent refuses as stale. */
      readonly currentCaseVersion?: string;
      /** Payload hash at confirm time; mismatch with the intent refuses as stale. */
      readonly currentActionPayloadHash?: string;
    }
  | { readonly type: "tick"; readonly nowMs: number }
  | { readonly type: "abandon"; readonly nowMs: number }
  | { readonly type: "reset" };

/** FNV-1a (32-bit) hex digest of a canonical payload string. Deterministic, sync, no deps. */
export function computeActionPayloadHash(payload: {
  readonly caseId: string;
  readonly caseVersion: string;
  readonly actionLabel: string;
}): string {
  const canonical = `${payload.caseId}\n${payload.caseVersion}\n${payload.actionLabel}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function makeApprovalIntent(
  input: Omit<ApprovalIntent, "actionPayloadHash" | "createdAtMs"> & {
    readonly actionPayloadHash?: string;
  },
  nowMs: number,
): ApprovalIntent {
  return {
    caseId: input.caseId,
    caseVersion: input.caseVersion,
    actionLabel: input.actionLabel,
    actionPayloadHash: input.actionPayloadHash ?? computeActionPayloadHash(input),
    createdAtMs: nowMs,
  };
}

export function isIntentExpired(intent: ApprovalIntent, nowMs: number, ttlMs: number = DEFAULT_MIRROR_TTL_MS): boolean {
  return nowMs - intent.createdAtMs > ttlMs;
}

function withIntent(
  state: ApproveMirrorState,
): Extract<ApproveMirrorState, { readonly intent: ApprovalIntent }> | null {
  return "intent" in state && state.intent !== null ? (state as Extract<ApproveMirrorState, { readonly intent: ApprovalIntent }>) : null;
}

/**
 * Pure transition. `confirm` before `mirrored` is ignored (effect typed,
 * state unchanged) — it can never sign. Expiry is checked on confirm and
 * on `tick`. Re-intent (`intentSpoken`) replaces any in-flight intent.
 */
export function reduceApproveMirror(
  state: ApproveMirrorState,
  event: ApproveMirrorEvent,
  ttlMs: number = DEFAULT_MIRROR_TTL_MS,
): ApproveMirrorResult {
  if (event.type === "reset") {
    return { state: { status: "idle" }, effect: "reset" };
  }
  if (event.type === "intentSpoken") {
    return {
      state: { status: "mirroring", intent: makeApprovalIntent(event.intent, event.nowMs) },
      effect: "intent_recorded",
    };
  }
  if (event.type === "abandon") {
    const current = withIntent(state);
    if (state.status === "confirmed" || state.status === "abandoned") {
      return { state, effect: "noop" };
    }
    return { state: { status: "abandoned", intent: current?.intent ?? null }, effect: "abandoned" };
  }

  if (event.type === "confirm" && state.status === "idle") {
    return { state, effect: "ignored_confirm_before_mirror" };
  }
  const current = withIntent(state);
  if (current === null) {
    return { state, effect: "noop" };
  }
  const intent = current.intent;

  if (event.type === "tick") {
    if ((state.status === "mirroring" || state.status === "mirrored") && isIntentExpired(intent, event.nowMs, ttlMs)) {
      return { state: { status: "expired", intent }, effect: "expired" };
    }
    return { state, effect: "noop" };
  }

  if (event.type === "mirrorCompleted") {
    if (state.status !== "mirroring") return { state, effect: "noop" };
    if (isIntentExpired(intent, event.nowMs, ttlMs)) {
      return { state: { status: "expired", intent }, effect: "expired" };
    }
    return { state: { status: "mirrored", intent, mirrorPath: event.path }, effect: "mirror_completed" };
  }

  // confirm
  if (state.status === "mirroring" || state.status === "idle") {
    return { state, effect: "ignored_confirm_before_mirror" };
  }
  if (state.status !== "mirrored") {
    return { state, effect: "noop" };
  }
  if (isIntentExpired(intent, event.nowMs, ttlMs)) {
    return { state: { status: "expired", intent }, effect: "expired" };
  }
  if (event.currentCaseVersion !== undefined && event.currentCaseVersion !== intent.caseVersion) {
    return { state: { status: "abandoned", intent }, effect: "refused_stale_version" };
  }
  if (
    event.currentActionPayloadHash !== undefined &&
    event.currentActionPayloadHash !== intent.actionPayloadHash
  ) {
    return { state: { status: "abandoned", intent }, effect: "refused_stale_payload" };
  }
  return {
    state: { status: "confirmed", intent, mirrorPath: state.mirrorPath, via: event.via, confirmedAtMs: event.nowMs },
    effect: "confirmed",
  };
}
