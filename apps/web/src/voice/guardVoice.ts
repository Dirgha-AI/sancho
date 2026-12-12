import { bundledRedFlagPack, isLanguageReviewed, resolvePhraseLanguage } from "@sancho/core";
import {
  guardAction,
  type GuardActionInput,
  type GuardResult,
  type GuardrailConsent,
  type GuardrailRedFlagState,
} from "@sancho/governance/guardrail";

/**
 * Voice-command guard for the web intake (E4-T1 PR-3, design /root/E4-guardrail-wiring-design-2026-12-12.md §2.3).
 *
 * Pure and dependency-light (no React, no LiveKit) so the decision mapping is unit-testable without a room.
 * Every voice command class runs through `guardAction` with `source: "voice"`:
 * - pack review is derived from the bundled red-flag pack for the intake language, never asserted by the caller;
 * - ASR confidence is passed through when the wire provides it (span/event confidence), otherwise `null`,
 *   which the guard treats as abstain for voice input — tightening only, never loosening;
 * - consent comes from stored records (mic/camera/cloud), with research always `false` (no
 *   `research_personal` consent kind exists yet).
 *
 * Red-flag arbitration runs FIRST at every call site (the intake reducer screens before this helper is
 * consulted; the voice agent's escalation arrives already routed). This module preserves that order:
 * a `triggered` screen always yields the `emergency` outcome here, even if the guard result for the
 * command action would otherwise allow or clamp — the red-flag route wins any conflict.
 */

/** Voice command classes that trigger an action. `confirm`/`appointment` have no voice caller in the tree today (tap only); their mapping is pinned here so a future voice caller inherits it. */
export type VoiceCommandClass = "start" | "answer" | "confirm" | "cancel" | "submit" | "appointment";

export const VOICE_COMMAND_ACTIONS: Readonly<Record<VoiceCommandClass, string>> = {
  start: "start_voice_intake",
  answer: "submit_voice_answers",
  confirm: "confirm_voice_answers",
  cancel: "stop_voice_intake",
  submit: "submit_voice_answers",
  appointment: "confirm_appointment",
};

/** Closed guard reason code → plain-language string key (EN/HI catalogs), mirroring ResearchPlanScreen. */
export const VOICE_GUARD_REASON_KEYS: Readonly<Record<string, string>> = {
  mic_consent_missing_or_declined: "voice.guardBlockedMic",
  cloud_consent_missing_or_declined: "voice.guardBlockedCloud",
  camera_consent_missing_or_declined: "voice.guardBlocked",
  research_consent_missing_or_declined: "voice.guardBlocked",
  reminder_consent_missing_or_declined: "voice.guardBlocked",
};

export const VOICE_GUARD_BLOCKED_KEY = "voice.guardBlocked";

/**
 * What a voice command may do after the guard:
 * - `execute` — guard allowed; run the command.
 * - `execute_draft` — guard clamped; run it, but the artefact is a labelled draft only
 *   (callers keep it local/off-queue, never sent as final).
 * - `requires_tap_confirmation` — guard abstained to a clinician; the command never executes on voice
 *   alone. The caller downgrades it to the existing tap-confirmation step (intake review phase / review screen).
 * - `blocked` — guard refused; do not execute, do not save as screened. `reasonKey` is a plain-language
 *   catalog key for the refusal reason.
 * - `emergency` — red-flag arbitration already routed to emergency help. This always wins over the
 *   guard outcome for the command action.
 */
export type VoiceCommandOutcome =
  | { readonly kind: "execute"; readonly command: VoiceCommandClass; readonly guard: GuardResult }
  | { readonly kind: "execute_draft"; readonly command: VoiceCommandClass; readonly guard: GuardResult }
  | { readonly kind: "requires_tap_confirmation"; readonly command: VoiceCommandClass; readonly guard: GuardResult }
  | { readonly kind: "blocked"; readonly command: VoiceCommandClass; readonly guard: GuardResult; readonly reasonKey: string }
  | { readonly kind: "emergency"; readonly command: VoiceCommandClass; readonly guard: GuardResult };

/** The auditable guard record stored on intake state. Reason codes only — never transcript content. */
export interface VoiceGuardRecord {
  readonly command: VoiceCommandClass;
  readonly decision: GuardResult["decision"];
  readonly reasons: readonly string[];
  /** True when the command executed under clamp (labelled draft semantics). */
  readonly draft: boolean;
}

export function voiceGuardRecord(outcome: VoiceCommandOutcome): VoiceGuardRecord {
  return {
    command: outcome.command,
    decision: outcome.guard.decision,
    reasons: outcome.guard.reasons,
    draft: outcome.kind === "execute_draft",
  };
}

function blockedReasonKey(guard: GuardResult): string {
  for (const reason of guard.reasons) {
    const key = VOICE_GUARD_REASON_KEYS[reason];
    if (key !== undefined) return key;
  }
  return VOICE_GUARD_BLOCKED_KEY;
}

/**
 * Maps one guard result to a voice-command outcome. Exported separately from `decideVoiceCommand` so every
 * decision × command-class cell is unit-testable (as in PR-1/PR-2, where `allow`/`clamp` are unreachable
 * over the live path today but pinned at the mapping level).
 *
 * Two deliberate special cases, both documented here:
 * - Red-flag first: `triggered` screen state → `emergency`, whatever the guard said about the command
 *   action. A conflict between guard outcome and red-flag routing resolves to emergency help.
 * - `cancel` is a safety exit (like `show_emergency`): a non-triggered cancel always executes the exit
 *   and merely records the guard posture. Refusing a stop would trap the patient in a voice flow.
 */
export function mapVoiceGuard(
  command: VoiceCommandClass,
  guard: GuardResult,
  redFlagState: GuardrailRedFlagState,
): VoiceCommandOutcome {
  if (redFlagState === "triggered") {
    return { kind: "emergency", command, guard };
  }
  if (command === "cancel") {
    return { kind: "execute", command, guard };
  }
  switch (guard.decision) {
    case "allow":
      return { kind: "execute", command, guard };
    case "clamp":
      return { kind: "execute_draft", command, guard };
    case "clinician_review":
      return { kind: "requires_tap_confirmation", command, guard };
    case "refuse":
      return { kind: "blocked", command, guard, reasonKey: blockedReasonKey(guard) };
  }
}

/** Pack review derived from the bundled registry for one language tag — never caller-asserted. */
export function bundledPackReview(languageTag: string): "reviewed" | "machine_draft" {
  const resolved = resolvePhraseLanguage(bundledRedFlagPack, languageTag);
  return isLanguageReviewed(bundledRedFlagPack, resolved) ? "reviewed" : "machine_draft";
}

/** Guard consent from the latest stored grants. Research stays false until a research consent kind exists. */
export function voiceGuardConsent(granted: {
  readonly microphone: boolean;
  readonly camera: boolean;
  readonly cloud: boolean;
}): GuardrailConsent {
  return { mic: granted.microphone, camera: granted.camera, cloud: granted.cloud, research: false };
}

export interface DecideVoiceCommandInput {
  readonly command: VoiceCommandClass;
  readonly consent: GuardrailConsent;
  readonly redFlagState: GuardrailRedFlagState;
  readonly languageTag: string;
  /** ASR confidence when the wire provides it; absent today on most paths ⇒ `null` (guard abstains for voice). */
  readonly asrConfidence?: number | null;
}

/** Runs `guardAction` for one voice command class (`source: "voice"`) and maps the decision to an outcome. */
export function decideVoiceCommand(input: DecideVoiceCommandInput): VoiceCommandOutcome {
  const guard: GuardResult = guardAction({
    action: VOICE_COMMAND_ACTIONS[input.command],
    source: "voice",
    consent: input.consent,
    redFlagState: input.redFlagState,
    packReview: bundledPackReview(input.languageTag),
    asrConfidence: input.asrConfidence ?? null,
  });
  return mapVoiceGuard(input.command, guard, input.redFlagState);
}

/**
 * Guard record for the emergency route itself. The agent's escalation has already routed here
 * (red-flag arbitration first); `show_emergency` is the one action a triggered flag must never refuse,
 * and the guard returns `allow` for it even with consent signals missing — emergency help is never
 * blocked by a consent or confidence posture.
 */
export function voiceEmergencyGuard(input: {
  readonly consent: GuardrailConsent;
  readonly languageTag: string;
  readonly asrConfidence?: number | null;
}): GuardResult {
  const guardInput: GuardActionInput = {
    action: "show_emergency",
    source: "voice",
    consent: input.consent,
    redFlagState: "triggered",
    packReview: bundledPackReview(input.languageTag),
    asrConfidence: input.asrConfidence ?? null,
  };
  return guardAction(guardInput);
}

/**
 * Worst-span confidence for a finished voice intake: the minimum supplied confidence, or `null` when any
 * span lacks a usable one. Missing/low confidence can only tighten the guard posture, never loosen it.
 */
export function aggregateSpanConfidence(confidences: readonly (number | null | undefined)[]): number | null {
  if (confidences.length === 0) return null;
  let minimum: number | null = null;
  for (const confidence of confidences) {
    if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      return null;
    }
    minimum = minimum === null ? confidence : Math.min(minimum, confidence);
  }
  return minimum;
}
