import { describe, expect, it } from "vitest";
import { isEmergencyAction, isProhibitedAction, type GuardResult } from "@sancho/governance/guardrail";
import enStrings from "../i18n/strings/en.json";
import hiStrings from "../i18n/strings/hi.json";
import {
  VOICE_COMMAND_ACTIONS,
  VOICE_GUARD_BLOCKED_KEY,
  VOICE_GUARD_REASON_KEYS,
  aggregateSpanConfidence,
  bundledPackReview,
  decideVoiceCommand,
  mapVoiceGuard,
  voiceEmergencyGuard,
  voiceGuardConsent,
  voiceGuardRecord,
  type VoiceCommandClass,
} from "./guardVoice";

const allGranted = voiceGuardConsent({ microphone: true, camera: true, cloud: true });
const noneGranted = voiceGuardConsent({ microphone: false, camera: false, cloud: false });
const CLASSES: readonly VoiceCommandClass[] = ["start", "answer", "confirm", "cancel", "submit", "appointment"];
const result = (decision: GuardResult["decision"], reasons: readonly string[] = []): GuardResult => ({ decision, reasons });

describe("voice command action names", () => {
  it("never names a prohibited or instruction action (guardrail action-name trap)", () => {
    for (const action of Object.values(VOICE_COMMAND_ACTIONS)) {
      expect(isProhibitedAction(action)).toBe(false);
    }
    expect(isEmergencyAction("show_emergency")).toBe(true);
  });
});

describe("mapVoiceGuard decision mapping per voice command class", () => {
  it.each(CLASSES)("allow executes for %s", (command) => {
    const outcome = mapVoiceGuard(command, result("allow"), "negative_by_explicit_answer");
    expect(outcome.kind).toBe("execute");
    expect(voiceGuardRecord(outcome)).toMatchObject({ command, decision: "allow", draft: false });
  });

  it.each(CLASSES.filter((c) => c !== "cancel"))("clamp executes as labelled draft for %s", (command) => {
    const outcome = mapVoiceGuard(command, result("clamp", ["model_draft_clamped"]), "negative_by_explicit_answer");
    expect(outcome.kind).toBe("execute_draft");
    expect(voiceGuardRecord(outcome).draft).toBe(true);
  });

  it.each(CLASSES.filter((c) => c !== "cancel"))("clinician_review downgrades to tap-confirmation for %s (never executes)", (command) => {
    const outcome = mapVoiceGuard(command, result("clinician_review"), "unclear");
    expect(outcome.kind).toBe("requires_tap_confirmation");
  });

  it.each(CLASSES.filter((c) => c !== "cancel"))("refuse blocks %s with the mapped plain-language key", (command) => {
    const outcome = mapVoiceGuard(command, result("refuse", ["mic_consent_missing_or_declined"]), "unclear");
    expect(outcome.kind).toBe("blocked");
    if (outcome.kind === "blocked") expect(outcome.reasonKey).toBe("voice.guardBlockedMic");
  });

  it("refuse without a consent reason falls back to the generic blocked key", () => {
    const outcome = mapVoiceGuard("submit", result("refuse", ["prohibited_action"]), "unclear");
    expect(outcome.kind).toBe("blocked");
    if (outcome.kind === "blocked") expect(outcome.reasonKey).toBe(VOICE_GUARD_BLOCKED_KEY);
  });

  it("cancel always executes the safety exit (refuse/clamp/clinician_review record posture only)", () => {
    for (const decision of ["refuse", "clamp", "clinician_review", "allow"] as const) {
      expect(mapVoiceGuard("cancel", result(decision), "unclear").kind).toBe("execute");
    }
  });

  it.each(CLASSES)("red-flag triggered wins over every guard outcome for %s", (command) => {
    for (const decision of ["allow", "clamp", "clinician_review", "refuse"] as const) {
      expect(mapVoiceGuard(command, result(decision), "triggered").kind).toBe("emergency");
    }
  });
});

describe("decideVoiceCommand with bundled-registry derivation", () => {
  it("derives machine_draft pack review for every bundled language today", () => {
    for (const tag of ["en", "hi", "hi-Latn", "ta"]) expect(bundledPackReview(tag)).toBe("machine_draft");
  });

  it("voice + unclear + missing confidence abstains to tap-confirmation for start/answer/confirm/submit/appointment", () => {
    for (const command of CLASSES.filter((c) => c !== "cancel")) {
      const outcome = decideVoiceCommand({ command, consent: allGranted, redFlagState: "unclear", languageTag: "en", asrConfidence: null });
      expect(outcome.kind, command).toBe("requires_tap_confirmation");
      expect(outcome.guard.decision).toBe("clinician_review");
    }
  });

  it("high ASR confidence still abstains under a machine-draft pack (spoken input + cannot-clear reasons)", () => {
    const outcome = decideVoiceCommand({ command: "answer", consent: allGranted, redFlagState: "negative_by_explicit_answer", languageTag: "hi", asrConfidence: 0.95 });
    expect(outcome.kind).toBe("requires_tap_confirmation");
    expect(outcome.guard.reasons).toContain("machine_draft_spoken_input_requires_clinician_review");
    expect(outcome.guard.reasons).toContain("machine_draft_pack_cannot_clear_red_flag");
  });

  it("missing microphone consent blocks non-cancel commands with the mic plain-language key", () => {
    for (const command of CLASSES.filter((c) => c !== "cancel")) {
      const outcome = decideVoiceCommand({ command, consent: noneGranted, redFlagState: "unclear", languageTag: "en", asrConfidence: 0.95 });
      expect(outcome.kind, command).toBe("blocked");
      if (outcome.kind === "blocked") expect(outcome.reasonKey).toBe("voice.guardBlockedMic");
      expect(outcome.guard.decision).toBe("refuse");
    }
    const cancel = decideVoiceCommand({ command: "cancel", consent: noneGranted, redFlagState: "unclear", languageTag: "en", asrConfidence: null });
    expect(cancel.kind).toBe("execute");
    expect(cancel.guard.decision).toBe("refuse");
  });

  it("triggered screen yields the emergency outcome for every command class", () => {
    for (const command of CLASSES) {
      const outcome = decideVoiceCommand({ command, consent: allGranted, redFlagState: "triggered", languageTag: "en", asrConfidence: 0.95 });
      expect(outcome.kind, command).toBe("emergency");
    }
  });

  it("consent helper always leaves research false (no research consent kind exists)", () => {
    expect(allGranted).toEqual({ mic: true, camera: true, cloud: true, research: false });
    expect(noneGranted).toEqual({ mic: false, camera: false, cloud: false, research: false });
  });
});

describe("voiceEmergencyGuard", () => {
  it("allows show_emergency under a triggered flag even with no consent granted", () => {
    const guard = voiceEmergencyGuard({ consent: noneGranted, languageTag: "hi", asrConfidence: null });
    expect(guard.decision).toBe("allow");
    expect(guard.reasons).toEqual(["red_flag_triggered_emergency_route"]);
  });
});

describe("aggregateSpanConfidence (worst span wins, missing tightens to null)", () => {
  it("returns null for no spans and for any unusable value", () => {
    expect(aggregateSpanConfidence([])).toBeNull();
    expect(aggregateSpanConfidence([0.9, null])).toBeNull();
    expect(aggregateSpanConfidence([undefined])).toBeNull();
    expect(aggregateSpanConfidence([Number.NaN])).toBeNull();
    expect(aggregateSpanConfidence([1.2])).toBeNull();
    expect(aggregateSpanConfidence([-0.1])).toBeNull();
  });

  it("returns the minimum supplied confidence", () => {
    expect(aggregateSpanConfidence([0.9, 0.8, 0.95])).toBe(0.8);
    expect(aggregateSpanConfidence([0.7])).toBe(0.7);
  });
});

describe("plain-language guard strings (existing i18n pattern)", () => {
  it("every mapped reason key exists in EN and HI with a Hindi translation", () => {
    const keys = new Set([...Object.values(VOICE_GUARD_REASON_KEYS), VOICE_GUARD_BLOCKED_KEY]);
    const en = enStrings as Record<string, { text: string }>;
    const hi = hiStrings as Record<string, { text: string }>;
    for (const key of keys) {
      expect(en[key]?.text.length, key).toBeGreaterThan(0);
      expect(hi[key]?.text.length, key).toBeGreaterThan(0);
      expect(hi[key]?.text, key).not.toBe(en[key]?.text);
    }
  });
});
