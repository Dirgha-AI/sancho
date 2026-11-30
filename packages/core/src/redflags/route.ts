import type { RedFlagEvidence } from "./types.js";
import type { RedFlagResult } from "./evaluate.js";

/** The only dial target the package ever returns. */
export const EMERGENCY_DIAL_TARGET = "tel:112" as const;

/**
 * The three actions routing can return. None of them means routine, safe or no action. Each one carries the
 * evidence that caused it.
 */
export type RoutingDecision =
  | { readonly action: "emergency"; readonly dialTarget: typeof EMERGENCY_DIAL_TARGET; readonly evidence: readonly RedFlagEvidence[] }
  | { readonly action: "clinician_review_unclear"; readonly evidence: readonly RedFlagEvidence[] }
  | { readonly action: "clinician_review"; readonly evidence: readonly RedFlagEvidence[] };

/**
 * Maps a red-flag result to one action. Pure and synchronous. A state outside the four defined values falls back to
 * `clinician_review_unclear`, so an unexpected value never produces a reassuring action.
 */
export function routeRedFlags(result: RedFlagResult): RoutingDecision {
  switch (result.state) {
    case "triggered":
      return { action: "emergency", dialTarget: EMERGENCY_DIAL_TARGET, evidence: result.evidence };
    case "negative_by_explicit_answer":
      return { action: "clinician_review", evidence: result.evidence };
    case "unclear":
    case "not_screened":
      return { action: "clinician_review_unclear", evidence: result.evidence };
    default:
      return { action: "clinician_review_unclear", evidence: result.evidence };
  }
}
