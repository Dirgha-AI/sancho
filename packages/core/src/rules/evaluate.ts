import type { RedFlagState } from "../redflags/types.js";
import { digestValue } from "./fingerprint.js";
import {
  bundledRuleSet,
  type ExplainableRule,
  type RuleCitation,
  type RuleHook,
  type RuleNode,
  type RulePredicate,
  type RuleSet,
  type RuleSeverity,
} from "./schema.js";

/** Structural patient-view signals. No transcript text, answers or identifiers. */
export interface PatientViewSignals {
  readonly redFlagState: RedFlagState;
  readonly explicitYesCount: number;
  readonly phraseEvidenceCount: number;
  readonly languageReviewed: boolean;
  readonly allExplicitNo: boolean;
}

/** Structural order-select signals. No medication names, instructions or identifiers. */
export interface OrderSelectSignals {
  readonly hasMedication: boolean;
  readonly hasDoseInstruction: boolean;
  readonly hasSchedule: boolean;
  readonly hasDuration: boolean;
  readonly approvedByClinician: boolean;
  readonly instructionReviewed: boolean;
  readonly unconfirmedOcrMatch: boolean;
}

export type RuleEvaluationContext =
  | { readonly hook: "patient-view"; readonly signals: PatientViewSignals }
  | { readonly hook: "order-select"; readonly signals: OrderSelectSignals };

export type RuleNodeValue = boolean | number | string;

export interface RuleTraceNode {
  readonly id: string;
  readonly kind: RuleNode["kind"];
  readonly label: string;
  readonly dependsOn: readonly string[];
  readonly value: RuleNodeValue;
}

export interface RuleTrace {
  readonly ruleId: string;
  readonly ruleVersion: string;
  readonly ruleFingerprint: string;
  readonly hook: RuleHook;
  readonly fired: boolean;
  readonly severity: RuleSeverity;
  readonly title: string;
  readonly description: string;
  readonly emitCard: boolean;
  readonly citations: readonly RuleCitation[];
  readonly derivation: {
    readonly entry: string;
    readonly nodes: readonly RuleTraceNode[];
  };
  readonly traceFingerprint: string;
}

export interface RuleEvaluationResult {
  readonly hook: RuleHook;
  readonly ruleSetFingerprint: string;
  readonly traces: readonly RuleTrace[];
  readonly fired: readonly RuleTrace[];
}

/** Fingerprint of one rule definition (id, version, hook, citations, derivation, predicate). */
export function ruleFingerprint(rule: ExplainableRule): string {
  return digestValue(rule);
}

/** Fingerprint of a whole rule set. */
export function ruleSetFingerprint(ruleSet: RuleSet): string {
  return digestValue(ruleSet);
}

function signalValue(
  hook: RuleHook,
  signals: PatientViewSignals | OrderSelectSignals,
  signal: string,
): RuleNodeValue {
  const record = signals as unknown as Record<string, unknown>;
  const value = record[signal];
  if (typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return value;
  }
  // Fail closed: an unknown signal value is represented as false for order rules
  // and as an empty string for the state input, never undefined in the trace.
  return hook === "patient-view" && signal === "redFlagState" ? "" : false;
}

function evaluatePredicate(
  predicate: RulePredicate,
  signals: PatientViewSignals | OrderSelectSignals,
): boolean {
  switch (predicate.kind) {
    case "explicit_yes": {
      const patient = signals as PatientViewSignals;
      return typeof patient.explicitYesCount === "number" && patient.explicitYesCount > 0;
    }
    case "state_in": {
      const patient = signals as PatientViewSignals;
      return predicate.states.includes(patient.redFlagState);
    }
    case "signal_true": {
      const order = signals as OrderSelectSignals;
      return order[predicate.signal] === true;
    }
    case "signal_false": {
      const order = signals as OrderSelectSignals;
      return order[predicate.signal] !== true;
    }
    case "any_true": {
      const order = signals as OrderSelectSignals;
      return predicate.signals.some((signal) => order[signal] === true);
    }
    case "any_false": {
      const order = signals as OrderSelectSignals;
      return predicate.signals.some((signal) => order[signal] !== true);
    }
  }
}

/** Dependency-first topological order, stable by declaration index. */
function topologicalNodes(nodes: readonly RuleNode[], entry: string): RuleNode[] {
  const byId = new Map(nodes.map((node, index) => [node.id, { node, index }]));
  const ordered: RuleNode[] = [];
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    const item = byId.get(id);
    if (item === undefined) return;
    visited.add(id);
    const deps = [...item.node.dependsOn].sort(
      (left, right) => (byId.get(left)?.index ?? 0) - (byId.get(right)?.index ?? 0),
    );
    for (const dependency of deps) visit(dependency);
    ordered.push(item.node);
  };
  visit(entry);
  // Any nodes not reachable from the entry still appear (declaration order) so the
  // trace is a complete picture of the derivation graph.
  for (const node of nodes) {
    if (!visited.has(node.id)) {
      visited.add(node.id);
      ordered.push(node);
    }
  }
  return ordered;
}

function traceRule(rule: ExplainableRule, context: RuleEvaluationContext): RuleTrace {
  const fired = evaluatePredicate(rule.predicate, context.signals);
  const fingerprint = ruleFingerprint(rule);
  const nodes = topologicalNodes(rule.derivation.nodes, rule.derivation.entry).map((node) => {
    let value: RuleNodeValue;
    if (node.kind === "input") {
      value = signalValue(rule.hook, context.signals, node.signal ?? "");
    } else {
      value = fired;
    }
    return {
      id: node.id,
      kind: node.kind,
      label: node.label,
      dependsOn: [...node.dependsOn],
      value,
    };
  });
  const body = {
    ruleId: rule.id,
    ruleVersion: rule.version,
    ruleFingerprint: fingerprint,
    hook: rule.hook,
    fired,
    derivation: {
      entry: rule.derivation.entry,
      nodes: nodes.map((node) => ({ id: node.id, value: node.value })),
    },
  };
  return {
    ruleId: rule.id,
    ruleVersion: rule.version,
    ruleFingerprint: fingerprint,
    hook: rule.hook,
    fired,
    severity: rule.severity,
    title: rule.title,
    description: rule.description,
    emitCard: rule.emitCard !== false,
    citations: rule.citations,
    derivation: {
      entry: rule.derivation.entry,
      nodes,
    },
    traceFingerprint: digestValue(body),
  };
}

/**
 * Evaluates every rule for the context's hook against the structural signals.
 * Pure, synchronous, deterministic: the same rule set and signals always
 * produce the same traces and fingerprints. Traces carry structural values
 * only, never clinical text or identifiers.
 */
export function evaluateRules(
  context: RuleEvaluationContext,
  ruleSet: RuleSet = bundledRuleSet,
): RuleEvaluationResult {
  const traces = ruleSet.rules
    .filter((rule) => rule.hook === context.hook)
    .map((rule) => traceRule(rule, context));
  return {
    hook: context.hook,
    ruleSetFingerprint: ruleSetFingerprint(ruleSet),
    traces,
    fired: traces.filter((trace) => trace.fired),
  };
}
