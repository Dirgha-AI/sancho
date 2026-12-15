/**
 * Types for the append-only case ledger.
 *
 * One ledger belongs to one case. Every event is chained to the event before
 * it by hash, so a removed, reordered or edited event breaks verification
 * instead of being read as truth.
 *
 * Clinical event payloads are never stored. For those events the ledger keeps
 * only a sha256 of the canonical payload; the content itself stays in the
 * encrypted case store. The projection the UI reads therefore shows clinical
 * events as sealed entries with a count, never their words.
 */

/** Every event kind a case ledger can record. */
export const CASE_EVENT_TYPES = [
  "intake_recorded",
  "red_flag_raised",
  "evidence_read",
  "citation_verified",
  "clinician_decision",
  "artifact_signed",
] as const;
export type CaseEventType = (typeof CASE_EVENT_TYPES)[number];

/** Event kinds that carry clinical content. Their payload is stored hash-only. */
export const CLINICAL_EVENT_TYPES = ["clinician_decision", "artifact_signed"] as const;
export type ClinicalEventType = (typeof CLINICAL_EVENT_TYPES)[number];

/** Counts and ids only: no answers, no transcript, no free text. */
export interface IntakeRecordedPayload {
  readonly intakeId: string;
  /** BCP-47 tag the intake was captured in. */
  readonly language: string;
  /** How many questions were answered. A count, never the answers. */
  readonly answers: number;
}

export interface RedFlagRaisedPayload {
  readonly flagId: string;
  /** Stable red-flag code from the red-flag pack. */
  readonly code: string;
  readonly urgency: "emergency" | "urgent" | "routine";
}

export interface EvidenceReadPayload {
  readonly evidenceId: string;
  /** The source the evidence came from. */
  readonly sourceId: string;
  /** Bytes read from the source. */
  readonly byteLength: number;
}

export interface CitationVerifiedPayload {
  readonly citationId: string;
  readonly evidenceId: string;
  readonly verdict: "supported" | "unsupported" | "unverifiable";
}

/**
 * Clinical payload. The ledger hashes it and stores nothing else: the
 * rationale lives in the encrypted case store, not in the audit chain.
 */
export interface ClinicianDecisionPayload {
  readonly decisionId: string;
  readonly actorId: string;
  readonly decision: "approve" | "reject" | "request_more";
  readonly rationale: string;
}

/** Clinical payload, sealed like a decision. */
export interface ArtifactSignedPayload {
  readonly artifactId: string;
  readonly artifactKind: "referral" | "prescription" | "summary";
  readonly actorId: string;
  readonly content: string;
}

/** The full payload a caller hands to `append`, per event kind. */
export interface CaseEventPayloads {
  readonly intake_recorded: IntakeRecordedPayload;
  readonly red_flag_raised: RedFlagRaisedPayload;
  readonly evidence_read: EvidenceReadPayload;
  readonly citation_verified: CitationVerifiedPayload;
  readonly clinician_decision: ClinicianDecisionPayload;
  readonly artifact_signed: ArtifactSignedPayload;
}

/** What the ledger keeps instead of a clinical payload: its canonical sha256. */
export interface SealedPayload {
  readonly hashOnly: true;
  /** sha256 (lowercase hex) of the canonical JSON of the full clinical payload. */
  readonly sha256: string;
}

/** The payload as stored: inline for structural events, sealed for clinical ones. */
export type StoredPayload<T extends CaseEventType> = T extends ClinicalEventType
  ? SealedPayload
  : CaseEventPayloads[T];

/** What a caller appends. `timestamp` defaults to now. */
export interface CaseEventInput<T extends CaseEventType = CaseEventType> {
  readonly type: T;
  readonly caseId: string;
  readonly payload: CaseEventPayloads[T];
  /** Canonical ISO-8601 UTC instant (`YYYY-MM-DDTHH:mm:ss.sssZ`). Defaults to now. */
  readonly timestamp?: string;
}

export interface LedgerEventBase<T extends CaseEventType> {
  /** 1-based position in the chain. */
  readonly seq: number;
  readonly type: T;
  readonly caseId: string;
  /** Canonical ISO-8601 UTC instant. */
  readonly timestamp: string;
  /** Hash of the previous event; `GENESIS_HASH` for seq 1. */
  readonly prevHash: string;
  /** sha256 of the canonical JSON of this event without `hash`. */
  readonly hash: string;
  readonly payload: StoredPayload<T>;
}

export type LedgerEventOf<T extends CaseEventType> = LedgerEventBase<T>;

/** A stored event, discriminated by `type`. */
export type LedgerEvent = { [T in CaseEventType]: LedgerEventOf<T> }[CaseEventType];

/** The chain head. An empty ledger has seq 0 and the genesis hash. */
export interface LedgerHead {
  readonly seq: number;
  readonly hash: string;
}

/**
 * `brokenAt` is the 1-based sequence number where the chain stops verifying.
 * For a gap it is the first missing sequence number, not the event after it.
 */
export interface LedgerVerification {
  readonly ok: boolean;
  readonly brokenAt?: number;
}

/** One event as the UI projection exposes it: no prevHash, no mutation. */
export interface ProjectedEvent {
  readonly seq: number;
  readonly type: CaseEventType;
  readonly timestamp: string;
  readonly hash: string;
  readonly payload: LedgerEvent["payload"];
}

export interface RedFlagView {
  readonly flagId: string;
  readonly code: string;
  readonly urgency: RedFlagRaisedPayload["urgency"];
}

export interface CitationView {
  readonly citationId: string;
  readonly verdict: CitationVerifiedPayload["verdict"];
}

/** The verified, read-only view of a case that the UI renders. */
export interface CaseProjection {
  readonly caseId: string | null;
  readonly head: LedgerHead;
  readonly events: readonly ProjectedEvent[];
  readonly counts: Readonly<Record<CaseEventType, number>>;
  readonly redFlags: readonly RedFlagView[];
  /** Evidence ids, first-read order, no duplicates. */
  readonly evidenceRead: readonly string[];
  readonly citations: readonly CitationView[];
  /** Clinical decisions recorded. The content is sealed, so only the count is projected. */
  readonly clinicianDecisions: number;
  readonly signedArtifacts: number;
  readonly lastEventAt: string | null;
}

export type LedgerErrorCode = "invalid_event" | "case_mismatch" | "integrity";

export interface EventLedgerOptions {
  /**
   * Previously persisted events to replay. They are copied and frozen.
   * They are untrusted until `verify()` says otherwise: a tampered or gapped
   * seed still loads so that verification can name where the chain broke.
   */
  readonly events?: readonly LedgerEvent[];
}
