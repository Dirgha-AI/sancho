export const CORE_PACKAGE_NAME = "@sancho/core" as const;

export { ApiPathError, CoreValidationError } from "./errors.js";
export {
  CapabilityTier,
  LanguageEntry,
  ReviewStatus,
  bundledRegistry,
  loadRegistry,
  lookupLanguage,
  recordOnlyEntry,
} from "./language/registry.js";
export { normaliseLanguageTag } from "./language/tags.js";
export { createAuditId, createCaseId, createConsentId, createUuidV4 } from "./case/ids.js";
export {
  ApprovedInstruction,
  AuditEvent,
  CaseRecord,
  CaseStatus,
  ConsentKind,
  ConsentRecord,
  DoseSchedule,
  IntakeAnswer,
  OcrCandidate,
  Prescription,
  ProvenanceStep,
  ReportedFact,
  Reminder,
  TranslationStatus,
} from "./case/schemas.js";
export { FactSource } from "./case/primitives.js";
// Cross-spec contract names (FINAL-PLAN section 5): each zod schema is also exported as <Name>Schema.
export {
  ApprovedInstruction as ApprovedInstructionSchema,
  AuditEvent as AuditEventSchema,
  CaseRecord as CaseRecordSchema,
  ConsentRecord as ConsentRecordSchema,
  OcrCandidate as OcrCandidateSchema,
  Prescription as PrescriptionSchema,
  Reminder as ReminderSchema,
  ReportedFact as ReportedFactSchema,
} from "./case/schemas.js";export { RedFlagAnswer, RedFlagEvidence, RedFlagState } from "./redflags/types.js";
export { QUESTION_GROUPS, QuestionSpecSchema, loadQuestionSet, bundledQuestionSet, type QuestionGroup, type QuestionSpec } from "./questions.js";
export { bundledRedFlagPack, loadRedFlagPack, type RedFlagPack } from "./redflags/pack.js";
export { evaluateRedFlags, type RedFlagInput, type RedFlagResult } from "./redflags/evaluate.js";
export { EMERGENCY_DIAL_TARGET, routeRedFlags, type RoutingDecision } from "./redflags/route.js";
export { BriefSchema, compileBrief, type Brief } from "./brief/brief.js";
export { createApprovedInstruction, buildReminder, type ApprovedResult, type MissingFieldResult } from "./approval/instructions.js";
export { dueTimes } from "./approval/schedule.js";
export { toFhirR4Bundle, validateFhirR4Bundle, type FhirBundleEntry, type FhirProblem, type FhirR4Bundle, type FhirResource } from "./fhir.js";
export { bundledGreetings, loadGreetings, reviewedGreeting, type ReviewedGreeting } from "./approval/greetings.js";
export {
  DEMO_ORGANIZATION_ID,
  DEMO_TENANT_CONTEXT,
  OrganizationId,
  TenantRole,
  TenantContext,
  TenantAction,
  BreakGlassEvent,
  authorizeTenantAction,
  type AuthorizationDecision,
} from "./tenant.js";
export { redact } from "./privacy/redact.js";
export { apiPath, ROUTE_TEMPLATES, type ApiRoute } from "./privacy/api-path.js";
export {
  PrivacySafeEventSchema,
  createPrivacySafeLogger,
  type PrivacySafeEvent,
  type PrivacySafeSink,
} from "./observability.js";
export {
  ApproveRequestSchema,
  CapabilitiesResponseSchema,
  AsrRequestSchema,
  AsrResponseSchema,
  CaseListQuerySchema,
  CaseListResponseSchema,
  ChatRequestSchema,
  ChatResponseSchema,
  ConsultationSaveSchema,
  ConsultationSaveResponseSchema,
  ErrorBodySchema,
  ErrorCodeSchema,
  ExtractRequestSchema,
  ExtractResponseSchema,
  HealthResponseSchema,
  LidRequestSchema,
  LidResponseSchema,
  OcrRequestSchema,
  OcrResponseSchema,
  ProvenanceSchema,
  ProviderModeSchema,
  ProviderRouteSchema,
  TranslateRequestSchema,
  TranslateResponseSchema,
  TtsRequestSchema,
  TtsResponseSchema,
  VoiceModel,
  VoiceSessionRequestSchema,
  VoiceSessionResponseSchema,
  VoiceStatusResponseSchema,
  type ApproveRequest,
  type AsrRequest,
  type CapabilitiesResponse,
  type CaseListQuery,
  type CaseListResponse,
  type ChatRequest,
  type ChatResponse,
  type ConsultationSave,
  type ConsultationSaveResponse,
  type ErrorBody,
  type ErrorCode,
  type ExtractRequest,
  type HealthResponse,
  type LidRequest,
  type OcrRequest,
  type Provenance,
  type ProviderMode,
  type TranslateRequest,
  type TtsRequest,
  type VoiceSessionRequest,
  type VoiceSessionResponse,
  type VoiceStatusResponse,
} from "./api-contracts.js";
export {
  CALL_DIRECTIONS,
  CALL_FAILURE_CODES,
  CALL_STATES,
  CALL_TRANSFER_TARGET_KINDS,
  CallDirection,
  CallDirectionSchema,
  CallEvent,
  CallEventSchema,
  CallFailureCode,
  CallFlagId,
  CallMetadata,
  CallRecord,
  CallRecordSchema,
  CallState,
  CallStateSchema,
  CallTransferTarget,
  CallTransferTargetKind,
  VoiceCallTransitionError,
  canEnterIntake,
  requiresClinician,
  transitionCall,
  type VoiceCallTransitionErrorCode,
} from "./voice/call.js";
