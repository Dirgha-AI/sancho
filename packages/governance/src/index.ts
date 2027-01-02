/**
 * @sancho/governance — offline, deterministic governance primitives.
 *
 * Three things, all pure and dependency-light so they can run before any model,
 * any network call, or any cloud key:
 *
 * - `receipt` — the seven-field signed audit receipt.
 * - `policy` — the Rule 14 fail-closed tool-call evaluator.
 * - `redact` — Arniko structured-identifier redaction.
 * - `lokahi-wasm` — the same Rule 14 / red-flag logic compiled to a
 *   dependency-free pure-Rust WebAssembly module (`../wasm/lokahi_gate.wasm`).
 *
 * Nothing here imports the web app or the API, and importing this barrel
 * performs no I/O: the WASM loader reads its artefact only when called,
 * and only in Node, so Vite browser bundling stays clean.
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
  canonicalPublicKeyPem,
  receiptPublicKeyMatches,
  verifyReceipt,
  verifyReceiptBinding,
  verifySignature,
  verifySignatureWithKey,
  type ReceiptInput,
  type ReceiptVerificationOptions,
} from "./receipt.js";
export {
  reviewSigningPayload,
  reviewVerifier,
  signClinicianReview,
  verifyClinicianReviewSignature,
  type ReviewSignatureEnvelope,
  type ReviewVerificationOptions,
} from "./pack-review.js";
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
export {
  ASR_CONFIDENCE_FLOOR,
  GUARDRAIL_PROHIBITED_ACTIONS,
  GUARDRAIL_SIGNAL_FLOORS,
  POSTURE_LEVELS,
  POSTURE_ORDER,
  guardAction,
  isAtLeastAsRestrictive,
  isEmergencyAction,
  isInstructionAction,
  isResearchAction,
  postureRank,
  tighten,
  type GuardActionInput,
  type GuardResult,
  type GuardrailConsent,
  type GuardrailDecision,
  type GuardrailInput,
  type GuardrailRedFlagState,
  type GuardrailSignal,
  type GuardrailSource,
  type Posture,
} from "./guardrail.js";
export {
  classifyToolWithWasm,
  clearLokahiWasmCache,
  createLokahiWasmFromBytes,
  loadLokahiWasm,
  loadLokahiWasmAsync,
  loadLokahiWasmNode,
  screenRedFlagWithWasm,
  type LokahiRedFlagInput,
  type LokahiRedFlagVerdict,
  type LokahiToolVerdict,
  type LokahiWasmGate,
  type LokahiWasmToolDecision,
} from "./lokahi-wasm.js";
export {
  APPROVAL_RECORD_SCHEMA_FILE,
  APPROVAL_RECORD_SCHEMA_ID,
  approvalRecordFromSignedReceipt,
  approvalRecordViolations,
  type ApprovalRecordContext,
} from "./approval-record.js";
