import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  CASE_EVENT_TYPES,
  CLINICAL_EVENT_TYPES,
  type CaseEventInput,
  type CaseEventType,
  type CaseProjection,
  type CitationView,
  type ClinicalEventType,
  type EventLedgerOptions,
  type LedgerErrorCode,
  type LedgerEvent,
  type LedgerEventOf,
  type LedgerHead,
  type LedgerVerification,
  type ProjectedEvent,
  type RedFlagView,
  type SealedPayload,
} from "./types";

const encoder = new TextEncoder();
const HEX_DIGEST = /^[0-9a-f]{64}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const EVENT_TYPES: ReadonlySet<string> = new Set(CASE_EVENT_TYPES);
const CLINICAL_TYPES: ReadonlySet<string> = new Set(CLINICAL_EVENT_TYPES);

/** prevHash of the first event: 32 zero bytes, hex. */
export const GENESIS_HASH = "0".repeat(64);

export class LedgerError extends Error {
  constructor(
    readonly code: LedgerErrorCode,
    message: string,
    readonly brokenAt?: number,
  ) {
    super(message);
    this.name = "LedgerError";
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * RFC 8785-style canonical JSON: object keys sorted by UTF-16 code unit, no
 * whitespace, arrays in order, ECMAScript string and number serialisation.
 *
 * Values JSON cannot represent (undefined, NaN, Infinity, functions, symbols,
 * bigint) and cycles are rejected instead of being dropped or coerced to null:
 * a hash over a silently lossy encoding would not be an integrity check.
 */
export function canonicalJson(value: unknown): string {
  return canon(value, new Set<object>());
}

function canon(value: unknown, stack: Set<object>): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) throw new LedgerError("invalid_event", "non-finite numbers are not canonical JSON");
      return JSON.stringify(value);
    case "object": {
      if (stack.has(value)) throw new LedgerError("invalid_event", "cyclic values are not canonical JSON");
      stack.add(value);
      try {
        if (Array.isArray(value)) return `[${Array.from(value, (item) => canon(item, stack)).join(",")}]`;
        if (!isPlainObject(value)) throw new LedgerError("invalid_event", "only plain objects are canonical JSON");
        const entries = Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canon(value[key], stack)}`);
        return `{${entries.join(",")}}`;
      } finally {
        stack.delete(value);
      }
    }
    default:
      throw new LedgerError("invalid_event", `${typeof value} values are not canonical JSON`);
  }
}

/** Lowercase hex sha256 of the UTF-8 bytes of `input`. */
export function sha256Hex(input: string): string {
  return bytesToHex(sha256(encoder.encode(input)));
}

export function isClinicalEventType(type: CaseEventType): type is ClinicalEventType {
  return CLINICAL_TYPES.has(type);
}

function isCaseEventType(value: unknown): value is CaseEventType {
  return typeof value === "string" && EVENT_TYPES.has(value);
}

function assertCaseId(caseId: string): void {
  if (typeof caseId !== "string" || caseId.trim().length === 0) {
    throw new LedgerError("invalid_event", "caseId must be a non-empty string");
  }
}

function assertTimestamp(timestamp: string): void {
  if (!isTimestamp(timestamp)) {
    throw new LedgerError(
      "invalid_event",
      "timestamp must be a canonical ISO-8601 UTC instant (YYYY-MM-DDTHH:mm:ss.sssZ)",
    );
  }
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_INSTANT.test(value)) return false;
  const parsed = Date.parse(value);
  return !Number.isNaN(parsed) && new Date(parsed).toISOString() === value;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

function sealPayload(payload: unknown): SealedPayload {
  return deepFreeze({ hashOnly: true as const, sha256: sha256Hex(canonicalJson(payload)) });
}

function isLedgerEventShape(value: unknown): value is LedgerEvent {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  const payload = event.payload;
  const sealed =
    isPlainObject(payload) &&
    payload.hashOnly === true &&
    typeof payload.sha256 === "string" &&
    HEX_DIGEST.test(payload.sha256);
  return (
    typeof event.seq === "number" &&
    Number.isInteger(event.seq) &&
    event.seq >= 1 &&
    isCaseEventType(event.type) &&
    typeof event.caseId === "string" &&
    event.caseId.trim().length > 0 &&
    isTimestamp(event.timestamp) &&
    typeof event.prevHash === "string" &&
    HEX_DIGEST.test(event.prevHash) &&
    typeof event.hash === "string" &&
    HEX_DIGEST.test(event.hash) &&
    isPlainObject(payload) &&
    (isClinicalEventType(event.type) ? sealed : true)
  );
}

/**
 * An append-only, hash-chained ledger for one case.
 *
 * - `append` is the only writer. Stored events are deep-frozen, so neither a
 *   caller nor a UI can edit history in place.
 * - `verify` re-derives every hash and every link. A gap, a reorder, a
 *   duplicate, an edited field or an injected field all fail it.
 * - `rebuildCase` refuses to project a ledger that does not verify.
 *
 * A hash chain cannot detect a truncated tail on its own (dropping the last
 * events leaves a shorter valid chain). Anchor `head().hash` somewhere outside
 * the ledger when that matters.
 */
export class EventLedger {
  readonly #events: LedgerEvent[] = [];
  #caseId: string | null = null;
  #trusted: boolean | null = null;

  constructor(options: EventLedgerOptions = {}) {
    for (const event of options.events ?? []) {
      // structuredClone keeps exactly what was persisted (including tampering,
      // which verify must see) while cutting the caller's reference.
      const copy = deepFreeze(structuredClone(event)) as LedgerEvent;
      this.#events.push(copy);
      if (this.#caseId === null && typeof copy.caseId === "string" && copy.caseId.trim().length > 0) {
        this.#caseId = copy.caseId;
      }
    }
  }

  /**
   * Appends one event and returns the stored, frozen form.
   * Fails closed when the existing chain does not verify or the case does not match.
   */
  append<T extends CaseEventType>(input: CaseEventInput<T>): LedgerEventOf<T> {
    if (!isCaseEventType(input.type)) throw new LedgerError("invalid_event", "unknown event type");
    assertCaseId(input.caseId);
    if (this.#caseId !== null && this.#caseId !== input.caseId) {
      throw new LedgerError("case_mismatch", "one ledger holds exactly one case");
    }
    if (!isPlainObject(input.payload)) throw new LedgerError("invalid_event", "payload must be a plain object");
    const timestamp = input.timestamp ?? new Date().toISOString();
    assertTimestamp(timestamp);
    this.#ensureTrusted();

    const seq = this.#events.length + 1;
    const prevHash = this.head().hash;
    const payload = isClinicalEventType(input.type)
      ? sealPayload(input.payload)
      : (deepFreeze(JSON.parse(canonicalJson(input.payload))) as Record<string, unknown>);
    const content = { seq, type: input.type, caseId: input.caseId, timestamp, prevHash, payload };
    const event = deepFreeze({ ...content, hash: sha256Hex(canonicalJson(content)) }) as LedgerEventOf<T>;
    this.#events.push(event as LedgerEvent);
    this.#caseId = input.caseId;
    return event;
  }

  /** A frozen copy of the chain, oldest first. Elements are frozen too. */
  events(): readonly LedgerEvent[] {
    return Object.freeze([...this.#events]);
  }

  head(): LedgerHead {
    const last = this.#events[this.#events.length - 1];
    return Object.freeze(last ? { seq: last.seq, hash: last.hash } : { seq: 0, hash: GENESIS_HASH });
  }

  /** Re-derives the whole chain. Cheap enough to call on every read; no network, no store. */
  verify(): LedgerVerification {
    const result = this.#check();
    this.#trusted = result.ok;
    return Object.freeze(result);
  }

  /** The verified UI projection. Throws instead of showing a ledger that does not verify. */
  rebuildCase(): CaseProjection {
    const verification = this.verify();
    if (!verification.ok) {
      throw new LedgerError(
        "integrity",
        `case ledger does not verify at seq ${verification.brokenAt}`,
        verification.brokenAt,
      );
    }
    const counts: Record<CaseEventType, number> = {
      intake_recorded: 0,
      red_flag_raised: 0,
      evidence_read: 0,
      citation_verified: 0,
      clinician_decision: 0,
      artifact_signed: 0,
    };
    const events: ProjectedEvent[] = [];
    const redFlags: RedFlagView[] = [];
    const evidenceRead: string[] = [];
    const seenEvidence = new Set<string>();
    const citations: CitationView[] = [];
    let clinicianDecisions = 0;
    let signedArtifacts = 0;
    let lastEventAt: string | null = null;

    for (const event of this.#events) {
      counts[event.type] += 1;
      lastEventAt = event.timestamp;
      events.push(
        Object.freeze({
          seq: event.seq,
          type: event.type,
          timestamp: event.timestamp,
          hash: event.hash,
          payload: event.payload,
        }),
      );
      switch (event.type) {
        case "red_flag_raised":
          redFlags.push(
            Object.freeze({
              flagId: event.payload.flagId,
              code: event.payload.code,
              urgency: event.payload.urgency,
            }),
          );
          break;
        case "evidence_read":
          if (!seenEvidence.has(event.payload.evidenceId)) {
            seenEvidence.add(event.payload.evidenceId);
            evidenceRead.push(event.payload.evidenceId);
          }
          break;
        case "citation_verified":
          citations.push(
            Object.freeze({ citationId: event.payload.citationId, verdict: event.payload.verdict }),
          );
          break;
        case "clinician_decision":
          clinicianDecisions += 1;
          break;
        case "artifact_signed":
          signedArtifacts += 1;
          break;
        case "intake_recorded":
          break;
      }
    }

    return Object.freeze({
      caseId: this.#caseId,
      head: this.head(),
      events: Object.freeze(events),
      counts: Object.freeze(counts),
      redFlags: Object.freeze(redFlags),
      evidenceRead: Object.freeze(evidenceRead),
      citations: Object.freeze(citations),
      clinicianDecisions,
      signedArtifacts,
      lastEventAt,
    });
  }

  #ensureTrusted(): void {
    if (this.#trusted === true) return;
    const result = this.#check();
    if (!result.ok) {
      this.#trusted = false;
      throw new LedgerError(
        "integrity",
        `case ledger does not verify at seq ${result.brokenAt}`,
        result.brokenAt,
      );
    }
    this.#trusted = true;
  }

  #check(): LedgerVerification {
    let prevHash = GENESIS_HASH;
    let caseId: string | null = null;
    for (const [index, event] of this.#events.entries()) {
      const expectedSeq = index + 1;
      if (!isLedgerEventShape(event) || event.seq !== expectedSeq) return { ok: false, brokenAt: expectedSeq };
      if (caseId === null) caseId = event.caseId;
      else if (event.caseId !== caseId) return { ok: false, brokenAt: event.seq };
      if (event.prevHash !== prevHash) return { ok: false, brokenAt: event.seq };
      let recomputed: string;
      try {
        const { hash: _stored, ...content } = event;
        recomputed = sha256Hex(canonicalJson(content));
      } catch {
        return { ok: false, brokenAt: event.seq };
      }
      if (recomputed !== event.hash) return { ok: false, brokenAt: event.seq };
      prevHash = event.hash;
    }
    return { ok: true };
  }
}

export function createEventLedger(options: EventLedgerOptions = {}): EventLedger {
  return new EventLedger(options);
}
