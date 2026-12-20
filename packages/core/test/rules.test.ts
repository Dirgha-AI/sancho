import { describe, expect, it } from "vitest";
import {
  CoreValidationError,
  bundledRuleSet,
  evaluateRules,
  loadRuleSet,
  ruleFingerprint,
  ruleSetFingerprint,
  sha256Hex,
  type OrderSelectSignals,
  type PatientViewSignals,
} from "../src/index.js";

const GOLDEN_RULE_FINGERPRINTS: Readonly<Record<string, string>> = {
  "rf.explicit_yes.emergency": "sha256:2100c40f71d547792848728f5a42a1315de08ac8ebd06851a38fe39a83bd9ce1",
  "rf.unclear.review": "sha256:40fdcd385b966558a7c2c4bd55e112dfc28893415c04f52382dd4505290dd7df",
  "rf.negative.cleared": "sha256:3007d3c1ba8307e85f48fc6ad31ca6a36f4ceb3cf7bd71064ee22d5a200a9587",
  "med.order.unapproved": "sha256:6ef8fd513efac096ef8b228400647322fb69304f858832dafcf20982bfbe7c13",
  "med.order.incomplete": "sha256:2c6d528a9f47dfb1f69ed2286060b112d9311803d60a3128677bca62010f5640",
  "med.order.unreviewed_instruction": "sha256:19ab3af2577b87333616156f8d96a0fd4d6602345d9819e548ddcf7e1337282a",
  "med.order.unconfirmed_ocr_candidate": "sha256:d3a81bd1dacd804a56fddd5ad2225f49fcca5995b2d6948612ea6439021e0feb",
};

const GOLDEN_RULE_SET_FINGERPRINT = "sha256:a8dfa0b3f1bde3b2b802057f454a3cfe082dec1f7b362bd687a930300c764d0b";

const GOLDEN_TRACE_FINGERPRINTS: Readonly<Record<string, readonly (readonly [string, boolean, string])[]>> = {
  patient_view_yes: [
    [
      "rf.explicit_yes.emergency",
      true,
      "sha256:d81d57d53d572574cc9d7f47bcf8c253f724ac2cf1c4cf1d14c32464341dc6fb",
    ],
    [
      "rf.unclear.review",
      false,
      "sha256:09fd55da8fe23674e63ca5de76814f5bf5db6b299d6709fcab4e93dc29f90a71",
    ],
    [
      "rf.negative.cleared",
      false,
      "sha256:0d3b93556272a31544427c2de76521ef0b8076ed56fb704a95e0702948556c85",
    ],
  ],
  patient_view_unclear: [
    [
      "rf.explicit_yes.emergency",
      false,
      "sha256:4c645ae526b2d6114051c682a54071eec44a264a08ab57cdece42597f1505c82",
    ],
    [
      "rf.unclear.review",
      true,
      "sha256:81ce0cfb2017327af1325db7d28d42bfbdfca157d463b361c369cd769c0ad849",
    ],
    [
      "rf.negative.cleared",
      false,
      "sha256:b9eaba55623cc8cfe1f808633bb007b1138e7c0d1983bf44bb15af1aac3e0dc0",
    ],
  ],
  patient_view_negative: [
    [
      "rf.explicit_yes.emergency",
      false,
      "sha256:4c645ae526b2d6114051c682a54071eec44a264a08ab57cdece42597f1505c82",
    ],
    [
      "rf.unclear.review",
      false,
      "sha256:a249c09ae1e932e07868524f96c50a8964a2a6086c07b2051c355017774653ea",
    ],
    [
      "rf.negative.cleared",
      true,
      "sha256:aa693ededc7515019d15674388cdd75fb0a672484e4395292950c82c98e3759f",
    ],
  ],
  order_select_unapproved: [
    [
      "med.order.unapproved",
      true,
      "sha256:864bd20cfac1535222bec177a4e98877696c85031b3c0a141c05ea53c044300b",
    ],
    [
      "med.order.incomplete",
      false,
      "sha256:8b432c4a5bb44dd823e20c55e67cf6f4beb8a638508b6a9a71f2ed502ee87247",
    ],
    [
      "med.order.unreviewed_instruction",
      true,
      "sha256:083b0752efd5f373e13a27b92a6fa6d9cec10e3de4150651b322c29f0aef8e02",
    ],
    [
      "med.order.unconfirmed_ocr_candidate",
      false,
      "sha256:0c32d445495a0585baca9a61cf662a446fdee8e13353e37776c658c0e7d6a5a0",
    ],
  ],
  order_select_ocr: [
    [
      "med.order.unapproved",
      false,
      "sha256:def1f93026f172466deeb4b40ac73289b2d667e306cb9249b039743ae0dd7e60",
    ],
    [
      "med.order.incomplete",
      true,
      "sha256:b03d55ca4526b26d25f696a671955f907dc5f3ec8d25f1a9770f60ccffb55d13",
    ],
    [
      "med.order.unreviewed_instruction",
      false,
      "sha256:f2ac7cc74c3ac5b3ad5ae61314e4a8845d221d394e096a352a715ff9f43c57ed",
    ],
    [
      "med.order.unconfirmed_ocr_candidate",
      true,
      "sha256:7eb5dc83fd560afc53df7cf7c8b60adc0d0edb3f9acfb28776af29d8bc7807b5",
    ],
  ],
};

const PATIENT_YES: PatientViewSignals = {
  redFlagState: "triggered",
  explicitYesCount: 1,
  phraseEvidenceCount: 0,
  languageReviewed: false,
  allExplicitNo: false,
};

const PATIENT_UNCLEAR: PatientViewSignals = {
  redFlagState: "unclear",
  explicitYesCount: 0,
  phraseEvidenceCount: 0,
  languageReviewed: false,
  allExplicitNo: false,
};

const PATIENT_NEGATIVE: PatientViewSignals = {
  redFlagState: "negative_by_explicit_answer",
  explicitYesCount: 0,
  phraseEvidenceCount: 0,
  languageReviewed: true,
  allExplicitNo: true,
};

const ORDER_UNAPPROVED: OrderSelectSignals = {
  hasMedication: true,
  hasDoseInstruction: true,
  hasSchedule: true,
  hasDuration: true,
  approvedByClinician: false,
  instructionReviewed: false,
  unconfirmedOcrMatch: false,
};

const ORDER_OCR: OrderSelectSignals = {
  hasMedication: true,
  hasDoseInstruction: false,
  hasSchedule: true,
  hasDuration: true,
  approvedByClinician: true,
  instructionReviewed: true,
  unconfirmedOcrMatch: true,
};

describe("explainable rule schema", () => {
  it("bundles seven validated rules across patient-view and order-select with citations", () => {
    expect(bundledRuleSet.schemaVersion).toBe("sancho.rules/v1");
    expect(bundledRuleSet.rules).toHaveLength(7);
    expect(bundledRuleSet.rules.filter((rule) => rule.hook === "patient-view")).toHaveLength(3);
    expect(bundledRuleSet.rules.filter((rule) => rule.hook === "order-select")).toHaveLength(4);
    const citationKinds = new Set<string>();
    for (const rule of bundledRuleSet.rules) {
      expect(rule.citations.length).toBeGreaterThan(0);
      for (const citation of rule.citations) citationKinds.add(citation.kind);
      expect(rule.review).toBe("machine_draft");
      const nodeIds = new Set(rule.derivation.nodes.map((node) => node.id));
      expect(nodeIds.has(rule.derivation.entry)).toBe(true);
    }
    expect([...citationKinds].sort()).toEqual(["guideline", "source"]);
  });

  it("rejects duplicate rule ids, cycles, missing citations and mismatched predicates", () => {
    const base = bundledRuleSet.rules[0]!;
    const copy = (overrides: Record<string, unknown>) => ({ ...structuredClone(base), ...overrides });
    expect(() => loadRuleSet({ schemaVersion: "sancho.rules/v1", rules: [copy({}), copy({})] })).toThrow(
      CoreValidationError,
    );
    expect(() =>
      loadRuleSet({
        schemaVersion: "sancho.rules/v1",
        rules: [copy({ citations: [] })],
      }),
    ).toThrow(CoreValidationError);
    expect(() =>
      loadRuleSet({
        schemaVersion: "sancho.rules/v1",
        rules: [
          copy({
            derivation: {
              entry: "outcome",
              nodes: [
                { id: "answers", kind: "input", label: "answers", dependsOn: [], signal: "explicitYesCount" },
                { id: "yes", kind: "predicate", label: "yes", dependsOn: ["outcome"] },
                { id: "outcome", kind: "outcome", label: "outcome", dependsOn: ["yes"] },
              ],
            },
          }),
        ],
      }),
    ).toThrow(CoreValidationError);
    expect(() =>
      loadRuleSet({
        schemaVersion: "sancho.rules/v1",
        rules: [copy({ predicate: { kind: "signal_true", signal: "hasMedication" } })],
      }),
    ).toThrow(CoreValidationError);
    expect(() =>
      loadRuleSet({
        schemaVersion: "sancho.rules/v1",
        rules: [
          copy({
            derivation: {
              entry: "outcome",
              nodes: [
                { id: "answers", kind: "input", label: "answers", dependsOn: [], signal: "not_a_signal" },
                { id: "yes", kind: "predicate", label: "yes", dependsOn: ["answers"] },
                { id: "outcome", kind: "outcome", label: "outcome", dependsOn: ["yes"] },
              ],
            },
          }),
        ],
      }),
    ).toThrow(CoreValidationError);
  });
});

describe("golden rule traces and fingerprints", () => {
  it("pins the rule set and every rule fingerprint", () => {
    expect(ruleSetFingerprint(bundledRuleSet)).toBe(GOLDEN_RULE_SET_FINGERPRINT);
    expect(
      Object.fromEntries(bundledRuleSet.rules.map((rule) => [rule.id, ruleFingerprint(rule)])),
    ).toEqual(GOLDEN_RULE_FINGERPRINTS);
  });

  it.each([
    ["patient_view_yes", { hook: "patient-view" as const, signals: PATIENT_YES }],
    ["patient_view_unclear", { hook: "patient-view" as const, signals: PATIENT_UNCLEAR }],
    ["patient_view_negative", { hook: "patient-view" as const, signals: PATIENT_NEGATIVE }],
    ["order_select_unapproved", { hook: "order-select" as const, signals: ORDER_UNAPPROVED }],
    ["order_select_ocr", { hook: "order-select" as const, signals: ORDER_OCR }],
  ])("matches the golden trace for %s", (name, context) => {
    const result = evaluateRules(context);
    expect(result.ruleSetFingerprint).toBe(GOLDEN_RULE_SET_FINGERPRINT);
    expect(result.traces.map((trace) => [trace.ruleId, trace.fired, trace.traceFingerprint])).toEqual(
      GOLDEN_TRACE_FINGERPRINTS[name],
    );
    expect(result.fired.map((trace) => trace.ruleId)).toEqual(
      GOLDEN_TRACE_FINGERPRINTS[name]!.filter(([, fired]) => fired).map(([ruleId]) => ruleId),
    );
  });

  it("emits a full derivation graph with structural node values only", () => {
    const result = evaluateRules({ hook: "patient-view", signals: PATIENT_YES });
    const emergency = result.traces.find((trace) => trace.ruleId === "rf.explicit_yes.emergency");
    expect(emergency).toBeDefined();
    expect(emergency?.derivation.entry).toBe("outcome");
    expect(emergency?.derivation.nodes).toEqual([
      expect.objectContaining({ id: "answers", kind: "input", value: 1 }),
      expect.objectContaining({ id: "yes", kind: "predicate", value: true }),
      expect.objectContaining({ id: "outcome", kind: "outcome", value: true }),
    ]);
    expect(emergency?.citations.map((citation) => citation.ref)).toEqual([
      "urn:sancho:redflags:explicit-answer:v1",
      "urn:sancho:guideline:danger-signs-routing:v1",
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toMatch(/transcript|medicineName|patientId/i);
  });

  it("is deterministic and changes the trace fingerprint when a signal changes", () => {
    const first = evaluateRules({ hook: "patient-view", signals: PATIENT_UNCLEAR });
    const second = evaluateRules({ hook: "patient-view", signals: PATIENT_UNCLEAR });
    expect(second).toEqual(first);
    const changed = evaluateRules({
      hook: "patient-view",
      signals: { ...PATIENT_UNCLEAR, explicitYesCount: 1 },
    });
    const firstEmergency = first.traces.find((trace) => trace.ruleId === "rf.explicit_yes.emergency");
    const changedEmergency = changed.traces.find((trace) => trace.ruleId === "rf.explicit_yes.emergency");
    expect(changedEmergency?.fired).toBe(true);
    expect(changedEmergency?.traceFingerprint).not.toBe(firstEmergency?.traceFingerprint);
  });

  it("implements SHA-256 correctly for fingerprinting", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});
