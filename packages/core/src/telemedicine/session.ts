import { z } from "zod";
import { IsoInstant, NonEmpty, UuidV4 } from "../case/primitives.js";
import { PackReviewState } from "../language/packs.js";
import { evaluateRedFlags } from "../redflags/evaluate.js";
import type { RedFlagPack } from "../redflags/pack.js";
import { routeRedFlags } from "../redflags/route.js";
import { RedFlagEvidence, RedFlagState } from "../redflags/types.js";

/**
 * Telemedicine call sessions, deterministic layer (sancho-M4).
 *
 * This module owns everything a call provider must not decide: the session
 * lifecycle, who may do what, the consent gate for recording, transcript
 * source tagging, and the red-flag screen. A provider adapter (see
 * apps/api) only creates rooms and tokens; it never sees these decisions.
 * The consent artefact itself is never copied here beyond its id and
 * digest: the receipt binding carries exactly those two fields and never
 * re-signs or wraps the artefact (see docs/ABDM-CORRECTION.md).
 *
 * Chosen consent behaviour, implemented here rather than in a provider:
 * without a bound consent artefact a session may run, but recording is
 * refused and the record stays in the visible `not_recorded` state. With an
 * artefact bound, recording may start. Both paths are tested.
 */

export const HexDigest = z.string().regex(/^[0-9a-f]{64}$/, "must be a 32-byte lowercase hex digest");
export type HexDigest = z.infer<typeof HexDigest>;

export const CallRole = z.enum(["patient", "clinician", "observer"]);
export type CallRole = z.infer<typeof CallRole>;

const CallActorRole = z.enum(["patient", "clinician", "observer", "system"]);
export type CallActorRole = z.infer<typeof CallActorRole>;

export const CallSessionStatus = z.enum(["created", "active", "ended", "fallback"]);
export type CallSessionStatus = z.infer<typeof CallSessionStatus>;

export const RecordingState = z.enum(["not_recorded", "recording"]);
export type RecordingState = z.infer<typeof RecordingState>;

/** Reference to a consent artefact captured by the tap/voice consent flow. Id and digest only, never content. */
export const ConsentArtefactRef = z.strictObject({
  artefactId: NonEmpty,
  digest: HexDigest,
});
export type ConsentArtefactRef = z.infer<typeof ConsentArtefactRef>;

export const CallParticipant = z.strictObject({
  participantId: NonEmpty,
  role: CallRole,
  joinedAtISO: IsoInstant,
  leftAtISO: IsoInstant.optional(),
});
export type CallParticipant = z.infer<typeof CallParticipant>;

/**
 * One transcript segment with its provenance. Every segment carries the ASR
 * provider and model, the language pack id and its review state, the
 * speaker role, and its time span. A segment without this tagging cannot
 * enter a session record.
 */
export const TranscriptSegment = z
  .strictObject({
    segmentId: NonEmpty,
    speakerId: NonEmpty,
    speakerRole: CallRole,
    asrProvider: NonEmpty,
    asrModel: NonEmpty,
    languageTag: NonEmpty,
    packId: NonEmpty,
    packReviewState: PackReviewState,
    startedAtISO: IsoInstant,
    endedAtISO: IsoInstant,
    text: NonEmpty,
  })
  .superRefine((segment, context) => {
    if (Date.parse(segment.endedAtISO) < Date.parse(segment.startedAtISO)) {
      context.addIssue({
        code: "custom",
        message: "segment end must not be before its start",
        path: ["endedAtISO"],
      });
    }
  });
export type TranscriptSegment = z.infer<typeof TranscriptSegment>;

export const CallEventType = z.enum([
  "created",
  "participant_joined",
  "participant_left",
  "consent_bound",
  "session_started",
  "recording_started",
  "recording_refused",
  "transcript_segment",
  "fallback",
  "call_ended",
]);
export type CallEventType = z.infer<typeof CallEventType>;

/**
 * One entry in the hash-chained session record. `detail` carries ids and
 * named states only, never transcript text or artefact content.
 */
export const CallSessionEvent = z.strictObject({
  seq: z.int().min(0),
  type: CallEventType,
  atISO: IsoInstant,
  actorId: NonEmpty,
  actorRole: CallActorRole,
  detail: NonEmpty.optional(),
  prevHash: HexDigest,
  hash: HexDigest,
});
export type CallSessionEvent = z.infer<typeof CallSessionEvent>;

export const CallScreening = z.strictObject({
  state: RedFlagState,
  evidence: z.array(RedFlagEvidence),
  action: z.enum(["emergency", "clinician_review", "clinician_review_unclear"]),
});
export type CallScreening = z.infer<typeof CallScreening>;

export const CallSessionRecord = z
  .strictObject({
    sessionId: UuidV4,
    caseId: UuidV4,
    providerId: NonEmpty,
    status: CallSessionStatus,
    recordingState: RecordingState,
    everRecorded: z.boolean(),
    fallbackReason: NonEmpty.nullable(),
    consentRef: ConsentArtefactRef.nullable(),
    participants: z.array(CallParticipant),
    segments: z.array(TranscriptSegment),
    events: z.array(CallSessionEvent),
    screening: CallScreening,
    createdAtISO: IsoInstant,
    startedAtISO: IsoInstant.nullable(),
    endedAtISO: IsoInstant.nullable(),
  })
  .superRefine((record, context) => {
    if (record.recordingState === "recording" && record.consentRef === null) {
      context.addIssue({
        code: "custom",
        message: "recording requires a bound consent artefact",
        path: ["consentRef"],
      });
    }
    if (record.status === "fallback" && record.fallbackReason === null) {
      context.addIssue({
        code: "custom",
        message: "a fallback session must name its reason",
        path: ["fallbackReason"],
      });
    }
  });
export type CallSessionRecord = z.infer<typeof CallSessionRecord>;

/**
 * The clinic-side binding a clinician receipt is signed over. It carries
 * the consent artefact by id and digest only. There is deliberately no
 * field that could hold the artefact itself.
 */
export const CallReceiptBinding = z.strictObject({
  sessionId: UuidV4,
  caseId: UuidV4,
  sessionHeadHash: HexDigest,
  eventCount: z.int().min(0),
  consentArtefactId: NonEmpty.nullable(),
  consentArtefactDigest: HexDigest.nullable(),
  recordingState: RecordingState,
  everRecorded: z.boolean(),
  actorId: NonEmpty,
  actorRole: z.literal("clinician"),
  createdAtISO: IsoInstant,
});
export type CallReceiptBinding = z.infer<typeof CallReceiptBinding>;

export type TelemedicineErrorCode =
  | "duplicate_participant"
  | "participant_not_found"
  | "participant_already_left"
  | "session_not_active"
  | "session_already_ended"
  | "session_already_started"
  | "consent_already_bound"
  | "consent_actor_not_patient"
  | "speaker_not_joined"
  | "speaker_role_mismatch"
  | "duplicate_segment"
  | "observer_cannot_sign"
  | "only_clinician_can_sign"
  | "receipt_session_not_ended";

export class TelemedicineError extends Error {
  readonly code: TelemedicineErrorCode;

  constructor(code: TelemedicineErrorCode, message: string) {
    super(message);
    this.name = "TelemedicineError";
    this.code = code;
  }
}

/** The previous-hash value of the first event in a chain. */
export const CALL_CHAIN_GENESIS = "0".repeat(64);

const SHA256_K: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * Synchronous SHA-256 over the UTF-8 form of `input`, as lowercase hex.
 * Core has no Node-only imports, so the chain hash is computed here rather
 * than borrowed from a platform module that may not exist everywhere the
 * record is verified.
 */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const message = new Uint8Array(paddedLength);
  message.set(bytes);
  message[bytes.length] = 0x80;
  const view = new DataView(message.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 4294967296));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let block = 0; block < paddedLength; block += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(block + i * 4);
    }
    for (let i = 16; i < 64; i += 1) {
      const x = w[i - 15] ?? 0;
      const y = w[i - 2] ?? 0;
      const s0 = rotateRight(x, 7) ^ rotateRight(x, 18) ^ (x >>> 3);
      const s1 = rotateRight(y, 17) ^ rotateRight(y, 19) ^ (y >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const bigS1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + bigS1 + choice + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const bigS0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (bigS0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

/** Canonical JSON: object keys sorted at every depth, undefined fields dropped. */
export function canonicaliseCallValue(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicaliseCallValue(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicaliseCallValue(entry)}`).join(",")}}`;
}

function eventHash(event: Omit<CallSessionEvent, "hash">): string {
  return sha256Hex(canonicaliseCallValue(event));
}

/** Recomputes every link of a record's chain. Any altered, reordered or dropped event fails closed. */
export function verifyCallChain(record: CallSessionRecord): boolean {
  let prevHash = CALL_CHAIN_GENESIS;
  for (const [index, event] of record.events.entries()) {
    if (event.seq !== index || event.prevHash !== prevHash) {
      return false;
    }
    const { hash, ...unsigned } = event;
    if (eventHash(unsigned) !== hash) {
      return false;
    }
    prevHash = hash;
  }
  return true;
}

/**
 * Runs call transcript segments through the same deterministic red-flag
 * screen as voice intake. Pure: the caller decides what an `emergency`
 * action means for the patient in front of them.
 */
export function screenCallTranscript(
  segments: readonly TranscriptSegment[],
  pack: RedFlagPack,
): CallScreening {
  const language = segments[segments.length - 1]?.languageTag ?? "en";
  const languagesSpoken = [...new Set(segments.map((segment) => segment.languageTag))];
  const result = evaluateRedFlags({
    language,
    languagesSpoken,
    transcript: segments.length > 0 ? segments.map((segment) => segment.text).join("\n") : undefined,
    answers: {},
    pack,
  });
  const routing = routeRedFlags(result);
  return CallScreening.parse({ state: result.state, evidence: result.evidence, action: routing.action });
}

export interface CreateCallSessionInput {
  readonly sessionId: string;
  readonly caseId: string;
  readonly providerId: string;
  readonly createdAtISO: string;
  readonly redFlagPack: RedFlagPack;
}

export interface StartCallInput {
  readonly atISO: string;
  readonly actorId: string;
  readonly requestRecording: boolean;
}

export interface StartCallResult {
  readonly status: CallSessionStatus;
  readonly recordingState: RecordingState;
}

const UNSCREENED: CallScreening = { state: "not_screened", evidence: [], action: "clinician_review_unclear" };

function cloneRecord(record: CallSessionRecord): CallSessionRecord {
  return CallSessionRecord.parse(JSON.parse(JSON.stringify(record)) as unknown);
}

/**
 * One call session as a deterministic aggregate. Methods validate against
 * the current record and append hash-chained events; nothing here performs
 * I/O or talks to a provider. Provider calls are orchestrated by the
 * caller (see startCallWithProvider) only after this layer has decided.
 */
export class CallSession {
  private readonly redFlagPack: RedFlagPack;
  private current: CallSessionRecord;

  constructor(input: CreateCallSessionInput) {
    this.redFlagPack = input.redFlagPack;
    this.current = CallSessionRecord.parse({
      sessionId: input.sessionId,
      caseId: input.caseId,
      providerId: input.providerId,
      status: "created",
      recordingState: "not_recorded",
      everRecorded: false,
      fallbackReason: null,
      consentRef: null,
      participants: [],
      segments: [],
      events: [],
      screening: UNSCREENED,
      createdAtISO: input.createdAtISO,
      startedAtISO: null,
      endedAtISO: null,
    });
    this.appendEvent({
      type: "created",
      atISO: input.createdAtISO,
      actorId: "system",
      actorRole: "system",
      detail: input.providerId,
    });
  }

  /** A validated deep copy. Mutating the copy cannot alter the session. */
  snapshot(): CallSessionRecord {
    return cloneRecord(this.current);
  }

  private appendEvent(event: {
    readonly type: CallEventType;
    readonly atISO: string;
    readonly actorId: string;
    readonly actorRole: CallActorRole;
    readonly detail?: string;
  }): void {
    const prevHash = this.current.events[this.current.events.length - 1]?.hash ?? CALL_CHAIN_GENESIS;
    const unsigned: Omit<CallSessionEvent, "hash"> = {
      seq: this.current.events.length,
      type: event.type,
      atISO: event.atISO,
      actorId: event.actorId,
      actorRole: event.actorRole,
      ...(event.detail === undefined ? {} : { detail: event.detail }),
      prevHash,
    };
    const entry: CallSessionEvent = CallSessionEvent.parse({ ...unsigned, hash: eventHash(unsigned) });
    this.current = { ...this.current, events: [...this.current.events, entry] };
  }

  private activeParticipant(participantId: string): CallParticipant | undefined {
    return this.current.participants.find(
      (participant) => participant.participantId === participantId && participant.leftAtISO === undefined,
    );
  }

  private requireNotEnded(): void {
    if (this.current.status === "ended") {
      throw new TelemedicineError("session_already_ended", "call session has ended");
    }
  }

  joinParticipant(input: {
    readonly participantId: string;
    readonly role: CallRole;
    readonly atISO: string;
  }): void {
    this.requireNotEnded();
    if (this.activeParticipant(input.participantId) !== undefined) {
      throw new TelemedicineError("duplicate_participant", "participant has already joined this call");
    }
    const participant: CallParticipant = CallParticipant.parse({
      participantId: input.participantId,
      role: input.role,
      joinedAtISO: input.atISO,
    });
    const rest = this.current.participants.filter((entry) => entry.participantId !== input.participantId);
    this.current = { ...this.current, participants: [...rest, participant] };
    this.appendEvent({
      type: "participant_joined",
      atISO: input.atISO,
      actorId: input.participantId,
      actorRole: input.role,
      detail: input.role,
    });
  }

  leaveParticipant(input: { readonly participantId: string; readonly atISO: string }): void {
    this.requireNotEnded();
    const participant = this.activeParticipant(input.participantId);
    if (participant === undefined) {
      const known = this.current.participants.some((entry) => entry.participantId === input.participantId);
      throw new TelemedicineError(
        known ? "participant_already_left" : "participant_not_found",
        "participant is not in this call",
      );
    }
    this.current = {
      ...this.current,
      participants: this.current.participants.map((entry) =>
        entry.participantId === input.participantId ? { ...entry, leftAtISO: input.atISO } : entry,
      ),
    };
    this.appendEvent({
      type: "participant_left",
      atISO: input.atISO,
      actorId: input.participantId,
      actorRole: participant.role,
      detail: participant.role,
    });
  }

  /**
   * Binds the patient consent artefact captured by the tap/voice flow.
   * Only the joined patient participant may bind it, and only once. The
   * record keeps the artefact id and digest; the artefact is not copied.
   */
  bindConsent(input: {
    readonly artefactId: string;
    readonly digest: string;
    readonly atISO: string;
    readonly actorId: string;
  }): void {
    this.requireNotEnded();
    if (this.current.consentRef !== null) {
      throw new TelemedicineError("consent_already_bound", "a consent artefact is already bound to this call");
    }
    const actor = this.activeParticipant(input.actorId);
    if (actor === undefined || actor.role !== "patient") {
      throw new TelemedicineError(
        "consent_actor_not_patient",
        "only the joined patient participant can bind consent",
      );
    }
    const consentRef: ConsentArtefactRef = ConsentArtefactRef.parse({
      artefactId: input.artefactId,
      digest: input.digest,
    });
    this.current = { ...this.current, consentRef };
    this.appendEvent({
      type: "consent_bound",
      atISO: input.atISO,
      actorId: input.actorId,
      actorRole: "patient",
      detail: `${consentRef.artefactId}:${consentRef.digest}`,
    });
  }

  /**
   * Starts the session. Recording begins only when it was requested and a
   * consent artefact is bound; a recording request without one is refused
   * into the visible `not_recorded` state and the session still runs.
   */
  start(input: StartCallInput): StartCallResult {
    if (this.current.status === "ended") {
      throw new TelemedicineError("session_already_ended", "call session has ended");
    }
    if (this.current.status === "active" || this.current.status === "fallback") {
      throw new TelemedicineError("session_already_started", "call session has already started");
    }
    if (this.activeParticipant(input.actorId) === undefined) {
      throw new TelemedicineError("participant_not_found", "starting participant is not in this call");
    }
    const actor = this.activeParticipant(input.actorId);
    this.current = { ...this.current, status: "active", startedAtISO: input.atISO };
    this.appendEvent({
      type: "session_started",
      atISO: input.atISO,
      actorId: input.actorId,
      actorRole: actor?.role ?? "system",
    });
    const consentRef = this.current.consentRef;
    if (input.requestRecording && consentRef !== null) {
      this.current = { ...this.current, recordingState: "recording", everRecorded: true };
      this.appendEvent({
        type: "recording_started",
        atISO: input.atISO,
        actorId: input.actorId,
        actorRole: actor?.role ?? "system",
        detail: consentRef.artefactId,
      });
    } else if (input.requestRecording) {
      this.appendEvent({
        type: "recording_refused",
        atISO: input.atISO,
        actorId: input.actorId,
        actorRole: actor?.role ?? "system",
        detail: "consent_required",
      });
    }
    return { status: this.current.status, recordingState: this.current.recordingState };
  }

  /**
   * Appends one source-tagged transcript segment and re-runs the
   * deterministic screen over the whole call transcript so far. Allowed in
   * the fallback state, where segments arrive from the tap/voice intake
   * path instead of a call provider.
   */
  appendSegment(segment: TranscriptSegment, atISO: string): CallScreening {
    if (this.current.status === "ended") {
      throw new TelemedicineError("session_already_ended", "call session has ended");
    }
    if (this.current.status === "created") {
      throw new TelemedicineError("session_not_active", "call session has not started");
    }
    const parsed: TranscriptSegment = TranscriptSegment.parse(segment);
    const speaker = this.activeParticipant(parsed.speakerId);
    if (speaker === undefined) {
      throw new TelemedicineError("speaker_not_joined", "segment speaker is not a joined participant");
    }
    if (speaker.role !== parsed.speakerRole) {
      throw new TelemedicineError("speaker_role_mismatch", "segment speaker role does not match the participant");
    }
    if (this.current.segments.some((entry) => entry.segmentId === parsed.segmentId)) {
      throw new TelemedicineError("duplicate_segment", "segment id is already in this call");
    }
    const segments = [...this.current.segments, parsed];
    const screening = screenCallTranscript(segments, this.redFlagPack);
    this.current = { ...this.current, segments, screening };
    this.appendEvent({
      type: "transcript_segment",
      atISO,
      actorId: parsed.speakerId,
      actorRole: parsed.speakerRole,
      detail: parsed.segmentId,
    });
    return screening;
  }

  /**
   * Degrades the session to the tap/voice intake path under the named
   * state `call_unavailable: <reason>`. Recording stops; segments may
   * still be appended and screened. This is a state, not an error wall.
   */
  markFallback(input: { readonly reason: string; readonly atISO: string; readonly actorId?: string }): string {
    this.requireNotEnded();
    const reason = input.reason.trim();
    if (reason.length === 0) {
      throw new TelemedicineError("session_not_active", "fallback reason must not be blank");
    }
    const fallbackReason = reason.startsWith("call_unavailable:") ? reason : `call_unavailable: ${reason}`;
    this.current = {
      ...this.current,
      status: "fallback",
      fallbackReason,
      recordingState: "not_recorded",
    };
    this.appendEvent({
      type: "fallback",
      atISO: input.atISO,
      actorId: input.actorId ?? "system",
      actorRole: "system",
      detail: fallbackReason,
    });
    return fallbackReason;
  }

  end(input: { readonly atISO: string; readonly actorId: string }): void {
    this.requireNotEnded();
    const actor = this.activeParticipant(input.actorId);
    this.current = {
      ...this.current,
      status: "ended",
      endedAtISO: input.atISO,
      recordingState: "not_recorded",
    };
    this.appendEvent({
      type: "call_ended",
      atISO: input.atISO,
      actorId: input.actorId,
      actorRole: actor?.role ?? "system",
      detail: this.current.everRecorded ? "recorded" : "not_recorded",
    });
  }

  /**
   * The only path to a clinician receipt binding. An observer can never
   * sign, a patient can never sign, and the actor must be a joined
   * clinician participant of an ended session. The binding carries the
   * consent artefact by id and digest only.
   */
  createReceiptBinding(input: {
    readonly actorId: string;
    readonly actorRole: CallRole;
    readonly atISO: string;
  }): CallReceiptBinding {
    if (input.actorRole === "observer") {
      throw new TelemedicineError("observer_cannot_sign", "an observer cannot sign a call receipt");
    }
    if (input.actorRole !== "clinician") {
      throw new TelemedicineError("only_clinician_can_sign", "only a clinician can sign a call receipt");
    }
    if (this.current.status !== "ended") {
      throw new TelemedicineError("receipt_session_not_ended", "a call receipt is signed after the call ends");
    }
    const actor = this.current.participants.find(
      (participant) =>
        participant.participantId === input.actorId &&
        participant.role === "clinician" &&
        participant.leftAtISO === undefined,
    );
    if (actor === undefined) {
      throw new TelemedicineError("only_clinician_can_sign", "signing clinician is not a joined participant");
    }
    const head = this.current.events[this.current.events.length - 1];
    return CallReceiptBinding.parse({
      sessionId: this.current.sessionId,
      caseId: this.current.caseId,
      sessionHeadHash: head?.hash ?? CALL_CHAIN_GENESIS,
      eventCount: this.current.events.length,
      consentArtefactId: this.current.consentRef?.artefactId ?? null,
      consentArtefactDigest: this.current.consentRef?.digest ?? null,
      recordingState: this.current.recordingState,
      everRecorded: this.current.everRecorded,
      actorId: input.actorId,
      actorRole: "clinician",
      createdAtISO: input.atISO,
    });
  }
}
