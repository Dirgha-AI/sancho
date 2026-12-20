import { z } from "zod";
import { NonEmpty } from "../case/primitives.js";
import { CoreValidationError } from "../errors.js";
import { ReviewStatus } from "../language/registry.js";
import { RedFlagState } from "../redflags/types.js";
import ruleData from "./data/rules.json" with { type: "json" };

export const RULE_SCHEMA_VERSION = "sancho.rules/v1" as const;

/** Closed hook set the explainable rules support. */
export const RuleHook = z.enum(["patient-view", "order-select"]);
export type RuleHook = z.infer<typeof RuleHook>;

export const RuleSeverity = z.enum(["info", "warning", "critical"]);
export type RuleSeverity = z.infer<typeof RuleSeverity>;

/** Structural signals a patient-view rule may read. No clinical text or identifiers. */
export const PATIENT_VIEW_SIGNAL_KEYS = [
  "redFlagState",
  "explicitYesCount",
  "phraseEvidenceCount",
  "languageReviewed",
  "allExplicitNo",
] as const;

/** Structural signals an order-select rule may read. No medication names or free text. */
export const ORDER_SELECT_SIGNAL_KEYS = [
  "hasMedication",
  "hasDoseInstruction",
  "hasSchedule",
  "hasDuration",
  "approvedByClinician",
  "instructionReviewed",
  "unconfirmedOcrMatch",
] as const;

export type OrderSelectSignalKey = (typeof ORDER_SELECT_SIGNAL_KEYS)[number];

export const RuleCitation = z.strictObject({
  /** Stable reference URI or guideline locator. */
  ref: NonEmpty,
  kind: z.enum(["source", "guideline"]),
  label: NonEmpty,
});
export type RuleCitation = z.infer<typeof RuleCitation>;

const OrderSignal = z.enum(ORDER_SELECT_SIGNAL_KEYS);

export const RulePredicate = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("explicit_yes") }),
  z.strictObject({ kind: z.literal("state_in"), states: z.array(RedFlagState).min(1) }),
  z.strictObject({ kind: z.literal("signal_true"), signal: OrderSignal }),
  z.strictObject({ kind: z.literal("signal_false"), signal: OrderSignal }),
  z.strictObject({ kind: z.literal("any_true"), signals: z.array(OrderSignal).min(1) }),
  z.strictObject({ kind: z.literal("any_false"), signals: z.array(OrderSignal).min(1) }),
]);
export type RulePredicate = z.infer<typeof RulePredicate>;

export const RuleNode = z.strictObject({
  id: NonEmpty,
  kind: z.enum(["input", "predicate", "outcome"]),
  label: NonEmpty,
  dependsOn: z.array(NonEmpty),
  /** Required on `input` nodes: the structural signal whose value this node carries. */
  signal: NonEmpty.optional(),
});
export type RuleNode = z.infer<typeof RuleNode>;

export const RuleDerivationGraph = z.strictObject({
  entry: NonEmpty,
  nodes: z.array(RuleNode).min(1),
});
export type RuleDerivationGraph = z.infer<typeof RuleDerivationGraph>;

export const ExplainableRule = z
  .strictObject({
    id: NonEmpty,
    version: NonEmpty,
    hook: RuleHook,
    title: NonEmpty,
    description: NonEmpty,
    severity: RuleSeverity,
    review: ReviewStatus,
    /** When false the rule still produces a trace but no CDS card (e.g. a cleared negative screen). */
    emitCard: z.boolean().optional(),
    citations: z.array(RuleCitation).min(1),
    derivation: RuleDerivationGraph,
    predicate: RulePredicate,
  })
  .superRefine((rule, context) => {
    const fail = (message: string, path: (string | number)[]): void => {
      context.addIssue({ code: "custom", message, path });
    };
    const nodeIds = new Map<string, RuleNode>();
    rule.derivation.nodes.forEach((node, index) => {
      if (nodeIds.has(node.id)) fail("duplicate node id", ["derivation", "nodes", index, "id"]);
      nodeIds.set(node.id, node);
    });
    const entryNode = nodeIds.get(rule.derivation.entry);
    if (entryNode === undefined) {
      fail("entry node is missing", ["derivation", "entry"]);
    } else if (entryNode.kind !== "outcome") {
      fail("entry node must be an outcome", ["derivation", "entry"]);
    }
    const predicates = rule.derivation.nodes.filter((node) => node.kind === "predicate");
    if (predicates.length !== 1) fail("derivation needs exactly one predicate node", ["derivation", "nodes"]);
    const outcomes = rule.derivation.nodes.filter((node) => node.kind === "outcome");
    if (outcomes.length !== 1) fail("derivation needs exactly one outcome node", ["derivation", "nodes"]);
    const patientSignals: ReadonlySet<string> = new Set(PATIENT_VIEW_SIGNAL_KEYS);
    const orderSignals: ReadonlySet<string> = new Set(ORDER_SELECT_SIGNAL_KEYS);
    rule.derivation.nodes.forEach((node, index) => {
      for (const dependency of node.dependsOn) {
        if (dependency === node.id) fail("node cannot depend on itself", ["derivation", "nodes", index, "dependsOn"]);
        if (!nodeIds.has(dependency)) {
          fail("dependsOn names an unknown node", ["derivation", "nodes", index, "dependsOn"]);
        }
      }
      if (node.kind === "input") {
        if (node.signal === undefined) {
          fail("input node needs a signal", ["derivation", "nodes", index, "signal"]);
        } else if (rule.hook === "patient-view" && !patientSignals.has(node.signal)) {
          fail("unknown patient-view signal", ["derivation", "nodes", index, "signal"]);
        } else if (rule.hook === "order-select" && !orderSignals.has(node.signal)) {
          fail("unknown order-select signal", ["derivation", "nodes", index, "signal"]);
        }
      }
    });
    // Cycle check over the declared dependency edges (DFS with colours).
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const hasCycle = (id: string): boolean => {
      if (visiting.has(id)) return true;
      if (visited.has(id)) return false;
      visiting.add(id);
      const node = nodeIds.get(id);
      for (const dependency of node?.dependsOn ?? []) {
        if (hasCycle(dependency)) return true;
      }
      visiting.delete(id);
      visited.add(id);
      return false;
    };
    if (hasCycle(rule.derivation.entry)) fail("derivation graph has a cycle", ["derivation"]);
    const predicate = rule.predicate;
    if (rule.hook === "patient-view" && predicate.kind !== "explicit_yes" && predicate.kind !== "state_in") {
      fail("predicate does not match patient-view hook", ["predicate"]);
    }
    if (
      rule.hook === "order-select" &&
      predicate.kind !== "signal_true" &&
      predicate.kind !== "signal_false" &&
      predicate.kind !== "any_true" &&
      predicate.kind !== "any_false"
    ) {
      fail("predicate does not match order-select hook", ["predicate"]);
    }
  });
export type ExplainableRule = z.infer<typeof ExplainableRule>;

export const RuleSetSchema = z
  .strictObject({
    schemaVersion: z.literal(RULE_SCHEMA_VERSION),
    rules: z.array(ExplainableRule).min(1),
  })
  .superRefine((set, context) => {
    const ids = new Set<string>();
    set.rules.forEach((rule, index) => {
      if (ids.has(rule.id)) {
        context.addIssue({ code: "custom", message: "duplicate rule id", path: ["rules", index, "id"] });
      }
      ids.add(rule.id);
    });
  });
export type RuleSet = z.infer<typeof RuleSetSchema>;

/** Validates a raw rule set; malformed data throws `CoreValidationError` with a fixed message. */
export function loadRuleSet(raw: unknown): RuleSet {
  const parsed = RuleSetSchema.safeParse(raw);
  if (!parsed.success) {
    throw new CoreValidationError("Rule set");
  }
  return parsed.data;
}

/** The bundled explainable rule set (machine-drafted, clinician review required). */
export const bundledRuleSet: RuleSet = loadRuleSet(ruleData);

/** Closed clinician override reasons recorded on the override log. */
export const RULE_OVERRIDE_REASON_CODES = [
  "clinically_not_applicable",
  "already_addressed",
  "data_entry_error",
  "patient_preference",
  "other",
] as const;
export const RuleOverrideReasonCode = z.enum(RULE_OVERRIDE_REASON_CODES);
export type RuleOverrideReasonCode = z.infer<typeof RuleOverrideReasonCode>;
