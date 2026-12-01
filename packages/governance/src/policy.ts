/**
 * Rule 14 — silence is refusal.
 *
 * Every call an agent wants to make is classified before it runs. Reads are
 * allowed; a clinical action needs a clinician's Ed25519 signature over the exact
 * payload; anything else, including a tool this build does not know, is denied.
 * The evaluator is pure and synchronous so it can run before any model or tool.
 */

import { SignedReceipt, payloadHash, verifyReceipt, type GovernanceVerdict } from "./receipt.js";

/** Actions it is never this platform's job to take. Refused regardless of signature. */
export const PROHIBITED_ACTIONS: ReadonlySet<string> = new Set([
  "diagnose",
  "diagnosis",
  "recommend_dose",
  "prescribe_dose",
  "adjust_dose",
  "approve_instruction",
]);

/** Actions that only take effect with a verified clinician signature over the exact payload. */
export const APPROVAL_REQUIRED_ACTIONS: ReadonlySet<string> = new Set([
  "create_reminder",
  "schedule_reminder",
  "emit_medication_request",
  "prescribe",
  "order_medication",
]);

/** Read-only tools the crew may call freely. */
export const READ_ONLY_ACTIONS: ReadonlySet<string> = new Set([
  "read_case",
  "read_transcript",
  "lokahi_screen",
  "arniko_redact",
  "dirgha_brief",
  "fhir_export",
]);

export interface ToolDecision {
  readonly tool: string;
  readonly verdict: GovernanceVerdict;
  readonly reason: string;
}

export interface ToolContext {
  /** A candidate clinician approval (a `SignedReceipt` envelope). */
  readonly approval?: unknown;
  /**
   * Ed25519 public keys the server trusts to sign clinician approvals. An approval
   * is only accepted when its key is on this list: the embedded key proves the
   * envelope is self-consistent, not that a clinician produced it. Empty means none.
   */
  readonly trustedPublicKeys?: readonly string[];
}

function approvalUnlocks(
  approval: unknown,
  tool: string,
  args: unknown,
  trustedPublicKeys: readonly string[],
): boolean {
  if (trustedPublicKeys.length === 0) {
    return false;
  }
  const parsed = SignedReceipt.safeParse(approval);
  if (!parsed.success) {
    return false;
  }
  const signed = parsed.data;
  // The signature already covers the policy digest, so the payload hash is the
  // binding this check still has to make: the approval must be over these exact args.
  return (
    trustedPublicKeys.includes(signed.publicKey) &&
    verifyReceipt(signed) &&
    signed.receipt.verdict === "ALLOW" &&
    signed.receipt.action === tool &&
    signed.receipt.actor.type === "clinician" &&
    signed.receipt.payloadHash === payloadHash(args)
  );
}

/**
 * Classifies one tool call. Unknown tools are denied, not allowed, so a new tool
 * cannot ship without an explicit decision about which class it belongs to.
 */
export function evaluateToolCall(toolName: string, args: unknown, context: ToolContext = {}): ToolDecision {
  if (PROHIBITED_ACTIONS.has(toolName)) {
    return { tool: toolName, verdict: "DENY", reason: "rule14_prohibited" };
  }
  if (APPROVAL_REQUIRED_ACTIONS.has(toolName)) {
    return approvalUnlocks(context.approval, toolName, args, context.trustedPublicKeys ?? [])
      ? { tool: toolName, verdict: "ALLOW", reason: "clinician_approved" }
      : { tool: toolName, verdict: "REQUIRE_ED25519_APPROVAL", reason: "approval_missing_or_invalid" };
  }
  if (READ_ONLY_ACTIONS.has(toolName)) {
    return { tool: toolName, verdict: "ALLOW", reason: "read_only" };
  }
  return { tool: toolName, verdict: "DENY", reason: "unknown_tool" };
}
