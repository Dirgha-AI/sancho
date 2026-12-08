import { z } from "zod";
import { IsoInstant, NonEmpty, UuidV4 } from "../case/primitives.js";
import { OrganizationId } from "../tenant.js";

/*
 * Transport-neutral call contracts. Events carry routing identifiers and fixed reason codes only: transcripts,
 * patient details and provider payloads stay outside this state machine.
 */

export const CALL_DIRECTIONS = ["inbound", "outbound", "web"] as const;
export const CallDirection = z.enum(CALL_DIRECTIONS);
export type CallDirection = z.infer<typeof CallDirection>;

export const CALL_STATES = [
  "initiated",
  "ringing",
  "notice_pending",
  "consent_pending",
  "intake",
  "emergency_escalation",
  "clinician_transfer",
  "brief_ready",
  "approval_pending",
  "closed",
  "failed",
] as const;
export const CallState = z.enum(CALL_STATES);
export type CallState = z.infer<typeof CallState>;

/** Fixed failure categories. Free-text failure reasons are deliberately not accepted. */
export const CALL_FAILURE_CODES = [
  "provider_error",
  "transport_error",
  "timeout",
  "cancelled",
  "internal_error",
] as const;
export const CallFailureCode = z.enum(CALL_FAILURE_CODES);
export type CallFailureCode = z.infer<typeof CallFailureCode>;

/** An opaque configured flag identifier, such as `en-chest-pain`; never matched text or clinical detail. */
export const CallFlagId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/, "must be a structured flag ID");
export type CallFlagId = z.infer<typeof CallFlagId>;

export const CALL_TRANSFER_TARGET_KINDS = ["human", "queue"] as const;
export const CallTransferTargetKind = z.enum(CALL_TRANSFER_TARGET_KINDS);
export type CallTransferTargetKind = z.infer<typeof CallTransferTargetKind>;

export const CallTransferTarget = z.strictObject({
  kind: CallTransferTargetKind,
});
export type CallTransferTarget = z.infer<typeof CallTransferTarget>;

export const CallEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("notice_acknowledged") }),
  z.strictObject({
    type: z.literal("consent_granted"),
    consentId: UuidV4,
  }),
  z.strictObject({ type: z.literal("consent_denied") }),
  z.strictObject({ type: z.literal("intake_started") }),
  z.strictObject({
    type: z.literal("red_flag_detected"),
    flagId: CallFlagId,
  }),
  z.strictObject({
    type: z.literal("transfer_requested"),
    target: CallTransferTarget,
  }),
  z.strictObject({ type: z.literal("brief_ready") }),
  z.strictObject({ type: z.literal("approval_recorded") }),
  z.strictObject({ type: z.literal("closed") }),
  z.strictObject({
    type: z.literal("failed"),
    reasonCode: CallFailureCode,
  }),
]);
export type CallEvent = z.infer<typeof CallEvent>;

/*
 * These values are opaque transport identifiers, not display names or notes. The strict key list prevents patient
 * fields from being added, while the identifier shape rejects whitespace and free-text metadata values.
 */
const CallMetadataIdentifier = z.string().regex(
  /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/,
  "must be an opaque identifier",
);

export const CallMetadata = z.strictObject({
  callId: CallMetadataIdentifier.optional(),
  room: CallMetadataIdentifier.optional(),
  providerCallId: CallMetadataIdentifier.optional(),
});
export type CallMetadata = z.infer<typeof CallMetadata>;

export const CallRecord = z.strictObject({
  id: UuidV4,
  tenantOrganizationId: OrganizationId,
  caseId: UuidV4.optional(),
  direction: CallDirection,
  state: CallState,
  languageTag: NonEmpty,
  consentId: UuidV4.optional(),
  recordingEnabled: z.boolean().default(false),
  createdAt: IsoInstant,
  updatedAt: IsoInstant,
  failureCode: CallFailureCode.optional(),
  metadata: CallMetadata,
});
export type CallRecord = z.infer<typeof CallRecord>;

// Schema aliases follow the gateway contract convention while retaining the case-schema names above.
export const CallDirectionSchema = CallDirection;
export const CallStateSchema = CallState;
export const CallEventSchema = CallEvent;
export const CallRecordSchema = CallRecord;

export type VoiceCallTransitionErrorCode = "invalid_transition";

/** Every rejected transition has the same fixed, non-PHI error code and message. */
export class VoiceCallTransitionError extends Error {
  readonly code: VoiceCallTransitionErrorCode = "invalid_transition";

  constructor() {
    super("Invalid voice call transition");
    this.name = "VoiceCallTransitionError";
  }
}

const NOTICE_ACKNOWLEDGEMENT_STATES: ReadonlySet<CallState> = new Set([
  "initiated",
  "ringing",
  "notice_pending",
]);

const TRANSFER_STATES: ReadonlySet<CallState> = new Set([
  "intake",
  "emergency_escalation",
  "brief_ready",
  "approval_pending",
]);

/** A call with consent recorded out of band can open intake once its notice phase is complete. */
export function canEnterIntake(record: CallRecord): boolean {
  return record.state === "consent_pending" && record.consentId !== undefined;
}

/** States whose next action needs a clinician rather than the automated intake flow. */
export function requiresClinician(record: CallRecord): boolean {
  return (
    record.state === "emergency_escalation" ||
    record.state === "clinician_transfer" ||
    record.state === "brief_ready" ||
    record.state === "approval_pending"
  );
}

function nextState(record: CallRecord, event: CallEvent): CallState {
  switch (event.type) {
    case "notice_acknowledged":
      if (!NOTICE_ACKNOWLEDGEMENT_STATES.has(record.state)) {
        throw new VoiceCallTransitionError();
      }
      return "consent_pending";
    case "consent_granted":
      if (record.state !== "consent_pending") {
        throw new VoiceCallTransitionError();
      }
      return "intake";
    case "consent_denied":
      if (record.state !== "consent_pending") {
        throw new VoiceCallTransitionError();
      }
      return "closed";
    case "intake_started":
      // Pre-recorded consent opens intake here; a repeated start notification is idempotent.
      if (
        record.consentId === undefined ||
        (record.state !== "consent_pending" && record.state !== "intake")
      ) {
        throw new VoiceCallTransitionError();
      }
      return "intake";
    case "red_flag_detected":
      if (record.state !== "intake") {
        throw new VoiceCallTransitionError();
      }
      return "emergency_escalation";
    case "transfer_requested":
      if (!TRANSFER_STATES.has(record.state)) {
        throw new VoiceCallTransitionError();
      }
      return "clinician_transfer";
    case "brief_ready":
      if (record.state !== "intake" && record.state !== "clinician_transfer") {
        throw new VoiceCallTransitionError();
      }
      return "brief_ready";
    case "approval_recorded":
      if (record.state !== "brief_ready") {
        throw new VoiceCallTransitionError();
      }
      return "approval_pending";
    case "closed":
      return "closed";
    case "failed":
      return "failed";
  }
}

/**
 * Applies one validated event without mutating the input. Terminal records reject every event, and timestamps must
 * not move backwards. Recording policy is not mutable through this event stream.
 */
export function transitionCall(record: CallRecord, event: CallEvent, now: string): CallRecord {
  const parsedRecord = CallRecord.safeParse(record);
  const parsedEvent = CallEvent.safeParse(event);
  const parsedNow = IsoInstant.safeParse(now);
  if (!parsedRecord.success || !parsedEvent.success || !parsedNow.success) {
    throw new VoiceCallTransitionError();
  }

  const current = parsedRecord.data;
  const transition = parsedEvent.data;
  const nowValue = Date.parse(parsedNow.data);
  if (nowValue < Date.parse(current.createdAt) || nowValue < Date.parse(current.updatedAt)) {
    throw new VoiceCallTransitionError();
  }
  if (current.state === "closed" || current.state === "failed") {
    throw new VoiceCallTransitionError();
  }

  const state = nextState(current, transition);
  return {
    ...current,
    ...(transition.type === "consent_granted" ? { consentId: transition.consentId } : {}),
    ...(transition.type === "failed" ? { failureCode: transition.reasonCode } : {}),
    state,
    updatedAt: parsedNow.data,
    metadata: { ...current.metadata },
  };
}
