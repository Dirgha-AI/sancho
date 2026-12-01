/**
 * @sancho/governance — offline, deterministic governance primitives.
 *
 * Three things, all pure and dependency-light so they can run before any model,
 * any network call, or any cloud key:
 *
 * - `receipt` — the seven-field signed audit receipt.
 * - `policy` — the Rule 14 fail-closed tool-call evaluator.
 * - `redact` — Arniko structured-identifier redaction.
 *
 * Nothing here imports the web app or the API, and nothing here performs I/O.
 */

export const GOVERNANCE_PACKAGE_NAME = "@sancho/governance" as const;

export { canonicalise } from "./canonical.js";
export { blake3Hex, digestOf } from "./digest.js";
export { ED25519_ALGORITHM, generateSigningKeyPair, type SigningKeyPair } from "./keys.js";
export {
  GovernanceVerdict,
  Receipt,
  ReceiptActor,
  ReceiptActorType,
  RECEIPT_FIELDS,
  SignedReceipt,
  createReceipt,
  payloadHash,
  policyDigest,
  receiptMessage,
  verifyReceipt,
  verifyReceiptBinding,
  verifySignature,
  type ReceiptInput,
} from "./receipt.js";
export {
  APPROVAL_REQUIRED_ACTIONS,
  PROHIBITED_ACTIONS,
  READ_ONLY_ACTIONS,
  evaluateToolCall,
  type ToolContext,
  type ToolDecision,
} from "./policy.js";
export {
  ARNIKO_PACK_REVIEW,
  redactText,
  redactionRuleIds,
  type RedactionFinding,
  type RedactionResult,
} from "./redact.js";
