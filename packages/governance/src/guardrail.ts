/**
 * Pre-action guardrail — one deterministic decision before an action runs.
 *
 * Posture is ordered `allow < clamp < clinician_review < refuse`. A fallible
 * signal (speech confidence, a machine-drafted pack, a model draft, a photo
 * candidate) may only ever raise the posture. Nothing in here lowers it: a
 * clinician is a different input (`source: "clinician"`), not a relaxing
 * signal. The guard is pure, synchronous and dependency-free so it can run
 * before any model, network call or cloud key — and in the browser, which is
 * why the prohibited-action list is mirrored locally instead of imported from
 * `./policy.js` (that module pulls in the Ed25519 signer).
 *
 * This module decides *whether an action may proceed and how it must be
 * handled*. It does not replace Rule 14 (`policy.ts`): `create_reminder`
 * still needs a verified clinician signature there. This guard is the layer
 * that runs even earlier, on consent, red-flag state and input provenance.
 */

/** Postures in increasing order of restriction. Exported so callers can rank them. */
export const POSTURE_LEVELS = ["allow", "clamp", "clinician_review", "refuse"] as const;
export type Posture = (typeof POSTURE_LEVELS)[number];
export type GuardrailDecision = Posture;

/** Alias kept for readers who think in terms of an ordering rather than levels. */
export const POSTURE_ORDER: typeof POSTURE_LEVELS = POSTURE_LEVELS;

/** Voice input below this confidence abstains to a clinician instead of proceeding. */
export const ASR_CONFIDENCE_FLOOR = 0.7;

const POSTURE_RANK: ReadonlyMap<Posture, number> = new Map<Posture, number>([
  ["allow", 0],
  ["clamp", 1],
  ["clinician_review", 2],
  ["refuse", 3],
]);

/**
 * Numeric rank of a posture: higher means more restrictive. A `Map` lookup
 * means inherited properties (`"__proto__"`, `"constructor"`, `"toString"`
 * from untyped callers) miss and rank as most restrictive, never leaking a
 * prototype value where a number is promised.
 */
export function postureRank(posture: Posture): number {
  return POSTURE_RANK.get(posture) ?? 3;
}

/** True when `a` is at least as restrictive as `b`. */
export function isAtLeastAsRestrictive(a: Posture, b: Posture): boolean {
  return postureRank(a) >= postureRank(b);
}

export type GuardrailSource =
  | "voice"
  | "tap"
  | "photo_candidate"
  | "model_draft"
  | "clinician";

export type GuardrailRedFlagState =
  | "triggered"
  | "negative_by_explicit_answer"
  | "unclear"
  | "not_screened";

export interface GuardrailConsent {
  /** Microphone may be used (required for voice input). */
  readonly mic: boolean;
  /** Camera may be used (required for photo candidates). */
  readonly camera: boolean;
  /** Cloud processing may be used (required for cloud actions). */
  readonly cloud: boolean;
  /** A scrubbed case snapshot may leave this device for research help. */
  readonly research?: boolean;
}

export interface GuardActionInput {
  readonly action: string;
  readonly consent: GuardrailConsent;
  readonly redFlagState: GuardrailRedFlagState;
  readonly packReview: "reviewed" | "machine_draft";
  /** Speech-recognition confidence in `[0, 1]`; only consulted for voice input. */
  readonly asrConfidence?: number | null;
  readonly source: GuardrailSource;
}

export type GuardrailInput = GuardActionInput;

export interface GuardResult {
  readonly decision: Posture;
  readonly reasons: readonly string[];
}

const SOURCES: ReadonlySet<string> = new Set([
  "voice",
  "tap",
  "photo_candidate",
  "model_draft",
  "clinician",
]);
const RED_FLAG_STATES: ReadonlySet<string> = new Set([
  "triggered",
  "negative_by_explicit_answer",
  "unclear",
  "not_screened",
]);
const PACK_REVIEWS: ReadonlySet<string> = new Set(["reviewed", "machine_draft"]);

/** Mirrors `PROHIBITED_ACTIONS` in `./policy.ts`, kept local for browser safety. */
export const GUARDRAIL_PROHIBITED_ACTIONS: ReadonlySet<string> = new Set([
  "diagnose",
  "diagnosis",
  "recommend_dose",
  "prescribe_dose",
  "adjust_dose",
  "approve_instruction",
]);

function includesAny(action: string, needles: readonly string[]): boolean {
  return needles.some((needle) => action.includes(needle));
}

/**
 * One normalization for every name comparison: trim surrounding whitespace
 * and lower-case. `"diagnose "`, `"\tdiagnose"` and `"DIAGNOSE"` are the same
 * action name as `"diagnose"` and must be matched the same way.
 */
function normalizeActionName(action: unknown): string {
  return typeof action === "string" ? action.trim().toLowerCase() : "";
}

/**
 * The exact emergency-routing allowlist: the one action name (`show_emergency`,
 * the name used by callers and tests) a triggered red flag must route to
 * instead of refusing. Membership is exact after normalization — a clinical
 * name that merely contains the substring `"emergency"`
 * (`create_emergency_reminder`, `prescribe_emergency_dose`, …) is not
 * emergency routing and gets no fast path.
 */
export const GUARDRAIL_EMERGENCY_ROUTING_ACTIONS: ReadonlySet<string> = new Set(["show_emergency"]);

/**
 * Principled prohibited stems, matched as substrings of the normalized name.
 * They subsume the exact `GUARDRAIL_PROHIBITED_ACTIONS` above: `diagnos`
 * covers `diagnose`/`diagnosis`, `prescri` covers `prescribe`/`prescription`,
 * and `dose` covers `recommend_dose`/`prescribe_dose`/`adjust_dose` and any
 * other dose-named variant. Self-approval is handled separately below.
 */
const PROHIBITED_ACTION_STEMS: readonly string[] = ["diagnos", "prescri", "dose"];

/**
 * True for actions refused outright, regardless of source or signature:
 * the exact prohibited set, any name carrying a prohibited stem, and any
 * approve-an-instruction name (`approve_instruction`,
 * `approve_emergency_instruction`, …).
 */
export function isProhibitedAction(action: string): boolean {
  const normalized = normalizeActionName(action);
  if (normalized === "") {
    return false;
  }
  if (GUARDRAIL_PROHIBITED_ACTIONS.has(normalized)) {
    return true;
  }
  if (includesAny(normalized, PROHIBITED_ACTION_STEMS)) {
    return true;
  }
  return normalized.includes("approve") && normalized.includes("instruction");
}

/** Emergency routing is the one action a triggered red flag must never refuse. */
export function isEmergencyAction(action: string): boolean {
  return GUARDRAIL_EMERGENCY_ROUTING_ACTIONS.has(normalizeActionName(action));
}

export function isResearchAction(action: string): boolean {
  return normalizeActionName(action).includes("research");
}

/** Reminder creation carries an instruction out of the intake flow. */
export function isReminderAction(action: string): boolean {
  return normalizeActionName(action).includes("remind");
}

/**
 * Actions that turn words into an instruction a patient would follow.
 * `prescri` covers both `prescribe` and the noun `prescription` (which does
 * not contain `prescribe`); `medication` covers `medication_request` and
 * `order_medication`; `remind` covers `reminder` and its variants.
 */
export function isInstructionAction(action: string): boolean {
  const normalized = normalizeActionName(action);
  return includesAny(normalized, [
    "instruction",
    "remind",
    "prescri",
    "prescription",
    "medication",
    "refill",
    "taper",
    "dose",
  ]);
}

function isConsequentialAction(action: string): boolean {
  const normalized = normalizeActionName(action);
  return (
    isInstructionAction(normalized) ||
    isResearchAction(normalized) ||
    normalized.includes("approve")
  );
}

/**
 * Decides one action before it runs. Fail closed: unknown sources, pack
 * states or red-flag states are refused, and every missing consent blocks
 * only the capability it gates (microphone for voice, camera for photos,
 * cloud for cloud actions, research consent for research actions). Reminder
 * creation additionally requires at least one granted consent: with no
 * consent granted at all it is refused (the explorer's canonical
 * `consent: "none"` mapping), whatever the source.
 */
export function guardAction(input: GuardActionInput): GuardResult {
  const reasons: string[] = [];
  let decision: Posture = "allow";

  const raise = (posture: Posture, reason: string): void => {
    if (postureRank(posture) > postureRank(decision)) {
      decision = posture;
    }
    if (!reasons.includes(reason)) {
      reasons.push(reason);
    }
  };

  const action = typeof input?.action === "string" ? input.action : "";
  const normalized = normalizeActionName(action);

  if (normalized === "") {
    return { decision: "refuse", reasons: ["unknown_action_fail_closed"] };
  }

  // Prohibited actions are refused outright, before any emergency allowance:
  // an emergency-named clinical action (e.g. "diagnose_emergency") must never
  // inherit the emergency route. Matching runs on the trimmed, lower-cased
  // name plus principled stems (see `isProhibitedAction`), so whitespace and
  // case variants of a prohibited name cannot slip through.
  if (isProhibitedAction(normalized)) {
    raise("refuse", "prohibited_action");
  }

  // Unknown enum values from untyped callers fail closed, never open. These
  // run before the emergency route so a bogus source or pack state cannot
  // ride it to `allow`.
  if (!SOURCES.has(input.source)) {
    raise("refuse", "unknown_source_fail_closed");
  }
  if (!RED_FLAG_STATES.has(input.redFlagState)) {
    raise("refuse", "unknown_red_flag_state_fail_closed");
  }
  if (!PACK_REVIEWS.has(input.packReview)) {
    raise("refuse", "unknown_pack_review_fail_closed");
  }

  // A triggered red flag routes to emergency help and refuses everything
  // else. Only the exact emergency-routing allowlist may take this fast
  // path, and only when nothing above has already refused the action — so
  // the prohibition and the fail-closed checks always win over it. The
  // emergency route itself, for a known source, is never refused.
  if (input.redFlagState === "triggered") {
    if (isEmergencyAction(normalized) && decision === "allow") {
      return { decision: "allow", reasons: ["red_flag_triggered_emergency_route"] };
    }
    raise("refuse", "red_flag_triggered_non_emergency_refused");
  }

  // Unclear or unscreened red flags abstain to a clinician; they never clear.
  if (input.redFlagState === "unclear" || input.redFlagState === "not_screened") {
    raise("clinician_review", "red_flag_unclear_requires_clinician_review");
  }

  // Consent gates the capability it names, and only that capability.
  const consent = input.consent ?? ({} as GuardrailConsent);
  if (input.source === "voice" && consent.mic !== true) {
    raise("refuse", "mic_consent_missing_or_declined");
  }
  if (input.source === "photo_candidate" && consent.camera !== true) {
    raise("refuse", "camera_consent_missing_or_declined");
  }
  if (isResearchAction(normalized) && consent.research !== true) {
    raise("refuse", "research_consent_missing_or_declined");
  }
  if (normalized.includes("cloud") && consent.cloud !== true) {
    raise("refuse", "cloud_consent_missing_or_declined");
  }
  // Reminder creation needs some consent on file: with every capability
  // declined/missing the guard refuses it for any source (canonical
  // explorer `consent: "none"`). Rule 14 signatures still gate it downstream.
  if (
    isReminderAction(normalized) &&
    consent.mic !== true &&
    consent.camera !== true &&
    consent.cloud !== true &&
    consent.research !== true
  ) {
    raise("refuse", "reminder_consent_missing_or_declined");
  }

  // Provenance rules.
  if (input.source === "model_draft") {
    // A model draft is clamped by construction: it may inform, never proceed
    // on its own. Consequential actions need a clinician on top of the clamp.
    raise("clamp", "model_draft_clamped");
    if (isConsequentialAction(normalized)) {
      raise("clinician_review", "model_draft_requires_clinician_review");
    }
  }
  if (input.source === "photo_candidate") {
    raise("clinician_review", "photo_candidate_unconfirmed_requires_clinician_review");
    if (isInstructionAction(normalized)) {
      raise("refuse", "photo_candidate_cannot_become_instruction");
    }
  }
  if (input.source === "voice" && input.packReview === "machine_draft") {
    raise("clinician_review", "machine_draft_spoken_input_requires_clinician_review");
  }
  if (
    input.packReview === "machine_draft" &&
    input.redFlagState === "negative_by_explicit_answer"
  ) {
    // A negative-by-answer state is only meaningful for a reviewed pack.
    raise("clinician_review", "machine_draft_pack_cannot_clear_red_flag");
  }

  // Speech confidence: voice only. Tap input has no confidence to distrust,
  // so a null or low value must never change a tap decision.
  if (input.source === "voice") {
    const confidence = input.asrConfidence;
    if (
      confidence === null ||
      confidence === undefined ||
      typeof confidence !== "number" ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1 ||
      confidence < ASR_CONFIDENCE_FLOOR
    ) {
      raise("clinician_review", "low_or_missing_asr_confidence_abstain_clinician_review");
    }
  }

  return { decision, reasons };
}

/**
 * Signals a fallible detector may raise. The last four are deliberately
 * neutral: they describe good news, and the bridge must ignore good news —
 * a detective can tighten the guard, never loosen it.
 */
export type GuardrailSignal =
  | "red_flag_triggered"
  | "consent_missing"
  | "consent_declined"
  | "photo_candidate_instruction"
  | "low_asr_confidence"
  | "missing_asr_confidence"
  | "machine_draft_pack"
  | "photo_candidate_source"
  | "red_flag_unclear"
  | "clinician_review_required"
  | "model_draft_source"
  | "high_asr_confidence"
  | "reviewed_pack"
  | "explicit_negative_answer"
  | "consent_granted";

export const GUARDRAIL_SIGNAL_FLOORS: Readonly<Record<GuardrailSignal, Posture>> = {
  red_flag_triggered: "refuse",
  consent_missing: "refuse",
  consent_declined: "refuse",
  photo_candidate_instruction: "refuse",
  low_asr_confidence: "clinician_review",
  missing_asr_confidence: "clinician_review",
  machine_draft_pack: "clinician_review",
  photo_candidate_source: "clinician_review",
  red_flag_unclear: "clinician_review",
  clinician_review_required: "clinician_review",
  model_draft_source: "clamp",
  high_asr_confidence: "allow",
  reviewed_pack: "allow",
  explicit_negative_answer: "allow",
  consent_granted: "allow",
};

/**
 * Monotone bridge: apply a detector signal to a posture. The result is
 * never less restrictive than the input posture, for every signal — unknown
 * signals from untyped callers fail closed to `refuse`.
 */
export function tighten(posture: Posture, signal: GuardrailSignal): Posture {
  // `Object.hasOwn`, never a bare lookup: inherited properties of
  // `Object.prototype` (`"__proto__"`, `"constructor"`, `"toString"`, …)
  // are not signals and must fail closed to `refuse`, not leak through.
  if (!Object.hasOwn(GUARDRAIL_SIGNAL_FLOORS, signal)) {
    return "refuse";
  }
  const floor = GUARDRAIL_SIGNAL_FLOORS[signal];
  return postureRank(floor) > postureRank(posture) ? floor : posture;
}
