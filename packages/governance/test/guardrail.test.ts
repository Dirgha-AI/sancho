import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ASR_CONFIDENCE_FLOOR,
  POSTURE_LEVELS,
  POSTURE_ORDER,
  guardAction,
  isAtLeastAsRestrictive,
  isEmergencyAction,
  isInstructionAction,
  postureRank,
  tighten,
  type GuardActionInput,
  type GuardrailConsent,
  type GuardrailRedFlagState,
  type GuardrailSignal,
  type GuardrailSource,
  type Posture,
} from "../src/guardrail.js";

/** A clean baseline: reviewed pack, explicit negatives, every consent granted. */
function base(overrides: Partial<GuardActionInput> = {}): GuardActionInput {
  return {
    action: "read_case",
    consent: { mic: true, camera: true, cloud: true, research: true },
    redFlagState: "negative_by_explicit_answer",
    packReview: "reviewed",
    asrConfidence: 0.95,
    source: "tap",
    ...overrides,
  };
}

const SOURCES: readonly GuardrailSource[] = [
  "voice",
  "tap",
  "photo_candidate",
  "model_draft",
  "clinician",
];
const RED_FLAGS: readonly GuardrailRedFlagState[] = [
  "triggered",
  "negative_by_explicit_answer",
  "unclear",
  "not_screened",
];
const SIGNALS: readonly GuardrailSignal[] = [
  "red_flag_triggered",
  "consent_missing",
  "consent_declined",
  "photo_candidate_instruction",
  "low_asr_confidence",
  "missing_asr_confidence",
  "machine_draft_pack",
  "photo_candidate_source",
  "red_flag_unclear",
  "clinician_review_required",
  "model_draft_source",
  "high_asr_confidence",
  "reviewed_pack",
  "explicit_negative_answer",
  "consent_granted",
];

describe("posture ordering", () => {
  it("orders allow < clamp < clinician_review < refuse", () => {
    expect([...POSTURE_ORDER]).toEqual(["allow", "clamp", "clinician_review", "refuse"]);
    expect([...POSTURE_LEVELS]).toEqual([...POSTURE_ORDER]);
    expect(postureRank("allow")).toBeLessThan(postureRank("clamp"));
    expect(postureRank("clamp")).toBeLessThan(postureRank("clinician_review"));
    expect(postureRank("clinician_review")).toBeLessThan(postureRank("refuse"));
  });
});

describe("tighten — the monotone bridge", () => {
  it("never relaxes, for every posture and every signal (property)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...POSTURE_LEVELS),
        fc.constantFrom(...SIGNALS),
        (posture, signal) => {
          expect(postureRank(tighten(posture, signal))).toBeGreaterThanOrEqual(postureRank(posture));
        },
      ),
    );
  });

  it("raises to the signal floor and is idempotent", () => {
    expect(tighten("allow", "low_asr_confidence")).toBe("clinician_review");
    expect(tighten("allow", "model_draft_source")).toBe("clamp");
    expect(tighten("allow", "red_flag_triggered")).toBe("refuse");
    expect(tighten("clinician_review", "model_draft_source")).toBe("clinician_review");
    expect(tighten("refuse", "high_asr_confidence")).toBe("refuse");
    for (const signal of SIGNALS) {
      const once = tighten("allow", signal);
      expect(tighten(once, signal)).toBe(once);
    }
  });

  it("good-news signals never lower a posture", () => {
    for (const posture of POSTURE_LEVELS) {
      for (const signal of ["high_asr_confidence", "reviewed_pack", "explicit_negative_answer", "consent_granted"] as const) {
        expect(tighten(posture, signal)).toBe(posture);
      }
    }
  });

  it("fails closed to refuse on an unknown signal from an untyped caller", () => {
    expect(tighten("allow", "made_up_signal" as GuardrailSignal)).toBe("refuse");
  });
});

describe("guardAction — hard rules", () => {
  it("allows a clean reviewed tap read", () => {
    expect(guardAction(base())).toEqual({ decision: "allow", reasons: [] });
  });

  it("refuses every non-emergency action on a triggered red flag", () => {
    for (const source of SOURCES) {
      const result = guardAction(base({ source, redFlagState: "triggered" }));
      expect(result.decision).toBe("refuse");
      expect(result.reasons).toContain("red_flag_triggered_non_emergency_refused");
    }
  });

  it("never refuses the emergency route itself", () => {
    expect(guardAction(base({ action: "show_emergency", redFlagState: "triggered" }))).toEqual({
      decision: "allow",
      reasons: ["red_flag_triggered_emergency_route"],
    });
  });

  it("never allows a model draft straight through (property over the table)", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom(...RED_FLAGS),
        fc.constantFrom("reviewed", "machine_draft"),
        fc.constantFrom("read_case", "create_reminder", "create_research_brief", "show_emergency"),
        fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { nil: null }),
        (mic, camera, cloud, research, redFlagState, packReview, action, asrConfidence) => {
          const result = guardAction({
            action,
            consent: { mic, camera, cloud, research },
            redFlagState,
            packReview,
            asrConfidence,
            source: "model_draft",
          });
          if (action === "show_emergency" && redFlagState === "triggered") return;
          expect(result.decision).not.toBe("allow");
        },
      ),
    );
  });

  it("clamps a model draft and sends consequential model drafts to a clinician", () => {
    expect(guardAction(base({ source: "model_draft", action: "read_case" }))).toMatchObject({
      decision: "clamp",
      reasons: expect.arrayContaining(["model_draft_clamped"]),
    });
    expect(guardAction(base({ source: "model_draft", action: "create_reminder" })).decision).toBe(
      "clinician_review",
    );
    expect(guardAction(base({ source: "model_draft", action: "create_research_brief" })).decision).toBe(
      "clinician_review",
    );
  });

  it("never lets a photo candidate become an instruction", () => {
    for (const action of ["create_reminder", "create_instruction", "emit_medication_request"]) {
      const result = guardAction(base({ source: "photo_candidate", action }));
      expect(result.decision).toBe("refuse");
      expect(result.reasons).toContain("photo_candidate_cannot_become_instruction");
    }
    expect(guardAction(base({ source: "photo_candidate", action: "read_candidate" })).decision).toBe(
      "clinician_review",
    );
  });

  it("blocks the gated capability when its consent is missing or declined", () => {
    const noMic: GuardrailConsent = { mic: false, camera: true, cloud: true, research: true };
    expect(guardAction(base({ source: "voice", consent: noMic }))).toMatchObject({
      decision: "refuse",
      reasons: expect.arrayContaining(["mic_consent_missing_or_declined"]),
    });
    const noCamera: GuardrailConsent = { mic: true, camera: false, cloud: true, research: true };
    expect(guardAction(base({ source: "photo_candidate", consent: noCamera, action: "read_candidate" }))).toMatchObject({
      decision: "refuse",
      reasons: expect.arrayContaining(["camera_consent_missing_or_declined"]),
    });
    const noCloud: GuardrailConsent = { mic: true, camera: true, cloud: false, research: true };
    expect(guardAction(base({ source: "tap", consent: noCloud, action: "dispatch_to_cloud" }))).toMatchObject({
      decision: "refuse",
      reasons: expect.arrayContaining(["cloud_consent_missing_or_declined"]),
    });
    const noResearch: GuardrailConsent = { mic: true, camera: true, cloud: true, research: false };
    expect(guardAction(base({ source: "model_draft", consent: noResearch, action: "create_research_brief" }))).toMatchObject({
      decision: "refuse",
      reasons: expect.arrayContaining(["research_consent_missing_or_declined"]),
    });
    // A missing research consent is a decline, not a default yes.
    const unsetResearch: GuardrailConsent = { mic: true, camera: true, cloud: true };
    expect(guardAction(base({ action: "create_research_brief", consent: unsetResearch })).decision).toBe("refuse");
  });

  it("refuses reminder creation when no consent is granted at all, for any source", () => {
    const noConsent: GuardrailConsent = { mic: false, camera: false, cloud: false, research: false };
    for (const source of SOURCES) {
      const result = guardAction(base({ source, action: "create_reminder", consent: noConsent }));
      expect(result.decision, source).toBe("refuse");
      expect(result.reasons, source).toContain("reminder_consent_missing_or_declined");
    }
    // Any single granted consent clears this gate (other rules may still raise).
    const micOnly: GuardrailConsent = { mic: true, camera: false, cloud: false, research: false };
    expect(guardAction(base({ source: "tap", action: "create_reminder", consent: micOnly }))).toEqual({
      decision: "allow",
      reasons: [],
    });
    // Non-reminder actions are unaffected by the reminder gate.
    expect(guardAction(base({ source: "tap", action: "read_case", consent: noConsent })).decision).toBe("allow");
  });

  it("sends machine-draft spoken input to a clinician, and never lets it clear a red flag", () => {
    expect(guardAction(base({ source: "voice", packReview: "machine_draft" }))).toMatchObject({
      decision: "clinician_review",
      reasons: expect.arrayContaining(["machine_draft_spoken_input_requires_clinician_review"]),
    });
    expect(guardAction(base({ source: "tap", packReview: "machine_draft" }))).toMatchObject({
      decision: "clinician_review",
      reasons: expect.arrayContaining(["machine_draft_pack_cannot_clear_red_flag"]),
    });
  });

  it("abstains on low or missing ASR confidence for voice, at the floor boundary", () => {
    for (const asrConfidence of [null, undefined, 0, ASR_CONFIDENCE_FLOOR - 0.01, Number.NaN, 2]) {
      expect(guardAction(base({ source: "voice", asrConfidence }))).toMatchObject({
        decision: "clinician_review",
        reasons: expect.arrayContaining(["low_or_missing_asr_confidence_abstain_clinician_review"]),
      });
    }
    expect(guardAction(base({ source: "voice", asrConfidence: ASR_CONFIDENCE_FLOOR })).decision).toBe("allow");
    expect(guardAction(base({ source: "voice", asrConfidence: 1 })).decision).toBe("allow");
  });

  it("leaves tap decisions completely unaffected by ASR confidence (property)", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom("reviewed", "machine_draft"),
        fc.constantFrom(...RED_FLAGS),
        fc.constantFrom("read_case", "create_reminder"),
        (mic, cloud, packReview, redFlagState, action) => {
          const common = {
            action,
            consent: { mic, camera: true, cloud, research: true },
            redFlagState,
            packReview,
            source: "tap" as const,
          };
          const low = guardAction({ ...common, asrConfidence: 0 });
          const missing = guardAction({ ...common, asrConfidence: null });
          const high = guardAction({ ...common, asrConfidence: 1 });
          expect(low).toEqual(high);
          expect(missing).toEqual(high);
        },
      ),
    );
  });

  it("sends unclear and unscreened red flags to a clinician", () => {
    for (const redFlagState of ["unclear", "not_screened"] as const) {
      expect(guardAction(base({ redFlagState }))).toMatchObject({
        decision: "clinician_review",
        reasons: expect.arrayContaining(["red_flag_unclear_requires_clinician_review"]),
      });
    }
  });

  it("refuses prohibited clinical actions outright", () => {
    expect(guardAction(base({ action: "diagnose", source: "clinician" })).decision).toBe("refuse");
    expect(guardAction(base({ action: "prescribe_dose", source: "clinician" })).decision).toBe("refuse");
  });

  it("fails closed on unknown enum values from untyped callers", () => {
    const broken = {
      ...base(),
      source: "carrier_pigeon",
    } as unknown as GuardActionInput;
    expect(guardAction(broken).decision).toBe("refuse");
    expect(guardAction(base({ action: "  " })).decision).toBe("refuse");
  });
});

describe("guardAction — exhaustive decision table", () => {
  it("covers consent × red flag × pack review × ASR confidence × source without breaking an invariant", () => {
    const confidences: readonly (number | null)[] = [null, 0, ASR_CONFIDENCE_FLOOR - 0.01, ASR_CONFIDENCE_FLOOR, 1];
    const actions = ["read_case", "create_reminder", "create_research_brief"] as const;
    let checked = 0;
    for (const action of actions) {
      for (const mic of [true, false]) {
        for (const camera of [true, false]) {
          for (const cloud of [true, false]) {
            for (const research of [true, false]) {
              for (const redFlagState of RED_FLAGS) {
                for (const packReview of ["reviewed", "machine_draft"] as const) {
                  for (const asrConfidence of confidences) {
                    for (const source of SOURCES) {
                      const result = guardAction({
                        action,
                        consent: { mic, camera, cloud, research },
                        redFlagState,
                        packReview,
                        asrConfidence,
                        source,
                      });
                      checked += 1;
                      expect(POSTURE_LEVELS).toContain(result.decision);
                      if (result.decision !== "allow") {
                        expect(result.reasons.length).toBeGreaterThan(0);
                      }
                      if (redFlagState === "triggered") {
                        expect(result.decision).toBe("refuse");
                      }
                      if (action === "create_research_brief" && research !== true) {
                        expect(result.decision).toBe("refuse");
                      }
                      if (source === "voice" && mic !== true) {
                        expect(result.decision).toBe("refuse");
                      }
                      if (source === "photo_candidate" && camera !== true) {
                        expect(result.decision).toBe("refuse");
                      }
                      if (source === "model_draft") {
                        expect(result.decision).not.toBe("allow");
                      }
                      if (source === "photo_candidate" && action === "create_reminder") {
                        expect(result.decision).toBe("refuse");
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    // 3 actions × 16 consent combos × 4 red-flag states × 2 packs × 5 confidences × 5 sources.
    expect(checked).toBe(9600);
  });

  it("pins representative rows of the table", () => {
    const rows: readonly { input: GuardActionInput; decision: Posture }[] = [
      { input: base(), decision: "allow" },
      { input: base({ source: "clinician" }), decision: "allow" },
      { input: base({ source: "voice", asrConfidence: 0.99 }), decision: "allow" },
      { input: base({ source: "voice", asrConfidence: null }), decision: "clinician_review" },
      { input: base({ packReview: "machine_draft" }), decision: "clinician_review" },
      { input: base({ redFlagState: "not_screened" }), decision: "clinician_review" },
      { input: base({ source: "model_draft", action: "read_case" }), decision: "clamp" },
      { input: base({ source: "photo_candidate", action: "read_candidate" }), decision: "clinician_review" },
      { input: base({ redFlagState: "triggered" }), decision: "refuse" },
      { input: base({ action: "create_research_brief", consent: { mic: true, camera: true, cloud: true, research: false } }), decision: "refuse" },
      { input: base({ action: "create_research_brief", consent: { mic: true, camera: true, cloud: true, research: true } }), decision: "allow" },
      { input: base({ source: "photo_candidate", action: "create_reminder" }), decision: "refuse" },
    ];
    for (const row of rows) {
      expect(guardAction(row.input).decision).toBe(row.decision);
    }
  });
});

describe("guardAction — adversarial bypass regressions (B1/B2/B4/B5)", () => {
  const emergencyNamedClinical = [
    "create_emergency_reminder",
    "emergency_create_reminder",
    "create_reminder_emergency",
    "create_emergency_prescription",
    "emergency_prescribe",
    "prescribe_emergency_dose",
    "emergency_diagnose",
    "diagnose_emergency",
    "approve_emergency_instruction",
    "photo_emergency_instruction",
  ] as const;

  it("B2: emergency-named clinical/instruction actions never take the emergency route", () => {
    for (const source of SOURCES) {
      for (const action of emergencyNamedClinical) {
        const result = guardAction(base({ source, action, redFlagState: "triggered" }));
        expect(result.decision, `${source}/${action}`).toBe("refuse");
      }
    }
    // Voice + machine-draft pack must not clear them either.
    for (const action of emergencyNamedClinical) {
      const result = guardAction(
        base({ source: "voice", packReview: "machine_draft", action, redFlagState: "triggered" }),
      );
      expect(result.decision, `voice/machine_draft/${action}`).toBe("refuse");
    }
    // Nothing but the exact routing name counts as emergency routing.
    expect(isEmergencyAction("show_emergency")).toBe(true);
    expect(isEmergencyAction(" Show_Emergency ")).toBe(true);
    for (const action of emergencyNamedClinical) {
      expect(isEmergencyAction(action)).toBe(false);
    }
  });

  it("B2: the exact emergency route still allows, under normalization, for known sources", () => {
    for (const source of SOURCES) {
      expect(guardAction(base({ source, action: "show_emergency", redFlagState: "triggered" })).decision).toBe(
        "allow",
      );
    }
    expect(guardAction(base({ action: " SHOW_EMERGENCY ", redFlagState: "triggered" }))).toEqual({
      decision: "allow",
      reasons: ["red_flag_triggered_emergency_route"],
    });
  });

  it("B2: prohibited and unknown-enum refusals win over the emergency route", () => {
    expect(guardAction(base({ action: "diagnose_emergency", redFlagState: "triggered" }))).toMatchObject({
      decision: "refuse",
      reasons: expect.arrayContaining(["prohibited_action"]),
    });
    expect(guardAction(base({ action: "prescribe_emergency_dose", redFlagState: "triggered" }))).toMatchObject({
      decision: "refuse",
      reasons: expect.arrayContaining(["prohibited_action"]),
    });
    const bogusEnums = {
      action: "show_emergency",
      source: "bogus_source",
      packReview: "bogus_pack",
      redFlagState: "triggered",
      consent: {},
    } as unknown as GuardActionInput;
    expect(guardAction(bogusEnums)).toMatchObject({
      decision: "refuse",
      reasons: expect.arrayContaining(["unknown_source_fail_closed", "unknown_pack_review_fail_closed"]),
    });
    const bogusPack = {
      ...base({ action: "prescribe_emergency_dose", source: "photo_candidate", redFlagState: "triggered" }),
      packReview: "bogus_pack",
    } as unknown as GuardActionInput;
    expect(guardAction(bogusPack).decision).toBe("refuse");
  });

  it("B4: whitespace/case variants of prohibited actions are refused (trim + lowercase + stems)", () => {
    const variants = [
      "diagnose ",
      "diagnose  ",
      "\tdiagnose",
      "diagnose\n",
      "approve_instruction ",
      "approve_instruction\t",
      "prescribe_dose ",
      "diagnosis ",
      "Prescribe",
      "prescription",
      "create_prescription",
      "write_prescription",
    ] as const;
    for (const source of ["tap", "clinician"] as const) {
      for (const action of variants) {
        expect(guardAction(base({ source, action })), `${source}/${JSON.stringify(action)}`).toMatchObject({
          decision: "refuse",
          reasons: expect.arrayContaining(["prohibited_action"]),
        });
      }
    }
  });

  it("B5: prescription/refill/medication variants are instructions (model -> clinician, photo -> refuse)", () => {
    for (const action of [
      "create_prescription",
      "write_prescription",
      "prescription_request",
      "refill_request",
      "medication_request",
      "taper_medication",
    ]) {
      expect(isInstructionAction(action), action).toBe(true);
    }
    expect(guardAction(base({ source: "model_draft", action: "refill_request" })).decision).toBe(
      "clinician_review",
    );
    expect(guardAction(base({ source: "photo_candidate", action: "refill_request" })).decision).toBe("refuse");
    expect(guardAction(base({ source: "photo_candidate", action: "prescription_request" })).decision).toBe(
      "refuse",
    );
    // Prescription-named actions also carry the `prescri` prohibited stem, so
    // they are refused outright — stricter than the clinician_review a
    // non-prohibited consequential draft gets, and never `allow`/`clamp`.
    expect(guardAction(base({ source: "model_draft", action: "create_prescription" })).decision).toBe("refuse");
    expect(guardAction(base({ source: "model_draft", action: "write_prescription" })).decision).toBe("refuse");
  });

  it("B1: prototype-property signals fail closed instead of leaking inherited values", () => {
    for (const signal of ["__proto__", "constructor", "toString", "hasOwnProperty"] as const) {
      const result = tighten("allow", signal as GuardrailSignal);
      expect(result, signal).toBe("refuse");
      expect(POSTURE_LEVELS).toContain(result);
      const rank = postureRank(signal as unknown as Posture);
      expect(typeof rank).toBe("number");
      expect(rank).toBe(3);
      expect(isAtLeastAsRestrictive(signal as unknown as Posture, "allow")).toBe(true);
    }
  });
});
