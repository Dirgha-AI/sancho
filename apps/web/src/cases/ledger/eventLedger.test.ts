import { describe, expect, it } from "vitest";
import { EventLedger, GENESIS_HASH, LedgerError, canonicalJson, createEventLedger, sha256Hex } from "./eventLedger";
import { type CaseEventInput, type LedgerEvent } from "./types";

const CASE_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_CASE_ID = "22222222-2222-4222-8222-222222222222";
const T1 = "2026-01-01T00:00:00.000Z";
const T2 = "2026-01-02T00:00:00.000Z";
const T3 = "2026-01-03T00:00:00.000Z";
const T4 = "2026-01-04T00:00:00.000Z";
const T5 = "2026-01-05T00:00:00.000Z";
const T6 = "2026-01-06T00:00:00.000Z";
const T7 = "2026-01-07T00:00:00.000Z";

/** One ledger with every event kind, in the order a case usually produces them. */
function fullLedger(): EventLedger {
  const ledger = createEventLedger();
  ledger.append({ type: "intake_recorded", caseId: CASE_ID, timestamp: T1, payload: { intakeId: "intake-1", language: "en-IN", answers: 12 } });
  ledger.append({ type: "red_flag_raised", caseId: CASE_ID, timestamp: T2, payload: { flagId: "flag-1", code: "chest_pain", urgency: "emergency" } });
  ledger.append({ type: "evidence_read", caseId: CASE_ID, timestamp: T3, payload: { evidenceId: "evidence-1", sourceId: "source-1", byteLength: 1024 } });
  ledger.append({ type: "citation_verified", caseId: CASE_ID, timestamp: T4, payload: { citationId: "citation-1", evidenceId: "evidence-1", verdict: "supported" } });
  ledger.append({ type: "clinician_decision", caseId: CASE_ID, timestamp: T5, payload: { decisionId: "decision-1", actorId: "clinician-1", decision: "approve", rationale: "chest pain red flag confirmed" } });
  ledger.append({ type: "artifact_signed", caseId: CASE_ID, timestamp: T6, payload: { artifactId: "artifact-1", artifactKind: "referral", actorId: "clinician-1", content: "refer to cardiology" } });
  return ledger;
}

function replay(events: readonly LedgerEvent[]): EventLedger {
  return createEventLedger({ events });
}

function replaceAt(events: readonly LedgerEvent[], index: number, next: LedgerEvent): LedgerEvent[] {
  return events.map((event, i) => (i === index ? next : event));
}

/** Recomputes one event's hash, as an attacker rewriting history would. */
function rehash(event: LedgerEvent): LedgerEvent {
  const { hash: _hash, ...content } = event;
  return { ...content, hash: sha256Hex(canonicalJson(content)) } as LedgerEvent;
}

function ledgerError(run: () => unknown): LedgerError {
  try {
    run();
  } catch (error) {
    if (error instanceof LedgerError) return error;
    throw error;
  }
  throw new Error("expected a LedgerError");
}

describe("canonicalJson", () => {
  it("sorts object keys and emits no insignificant whitespace", () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(canonicalJson({ z: null, a: [true, false] })).toBe('{"a":[true,false],"z":null}');
  });

  it("sorts nested keys while preserving array order", () => {
    expect(canonicalJson({ b: { d: 4, c: [3, { f: 6, e: 5 }] }, a: 1 })).toBe(
      '{"a":1,"b":{"c":[3,{"e":5,"f":6}],"d":4}}',
    );
  });

  it("sorts keys by UTF-16 code unit", () => {
    expect(canonicalJson({ é: 1, z: 2 })).toBe('{"z":2,"é":1}');
  });

  it("escapes strings the way JSON does", () => {
    expect(canonicalJson({ s: 'a"b\n' })).toBe('{"s":"a\\"b\\n"}');
  });

  it("serialises numbers like ECMAScript JSON", () => {
    expect(canonicalJson({ n: 1e21, m: 1e-7, z: -0 })).toBe('{"m":1e-7,"n":1e+21,"z":0}');
  });

  it("accepts shared references but rejects cycles", () => {
    const shared = { a: 1 };
    expect(canonicalJson({ y: shared, x: shared })).toBe('{"x":{"a":1},"y":{"a":1}}');
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => canonicalJson(cyclic)).toThrow(LedgerError);
  });

  it("rejects values JSON cannot represent instead of dropping or coercing them", () => {
    const bad: unknown[] = [undefined, Number.NaN, Number.POSITIVE_INFINITY, 10n, () => 1, Symbol("s")];
    for (const value of bad) expect(() => canonicalJson({ value })).toThrow(LedgerError);
  });

  it("rejects class instances, which are not I-JSON data", () => {
    expect(() => canonicalJson({ at: new Date(0) })).toThrow(LedgerError);
  });

  it("accepts scalars and arrays", () => {
    expect(canonicalJson([null, true, false, "x", 1])).toBe('[null,true,false,"x",1]');
  });
});

describe("sha256Hex", () => {
  it("matches the known sha256 vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("EventLedger append", () => {
  it("starts empty with the genesis head", () => {
    const ledger = createEventLedger();
    expect(ledger.events()).toEqual([]);
    expect(ledger.head()).toEqual({ seq: 0, hash: GENESIS_HASH });
    expect(ledger.verify()).toEqual({ ok: true });
  });

  it("numbers events from 1 and links each to the previous hash", () => {
    const ledger = fullLedger();
    const events = ledger.events();
    expect(events).toHaveLength(6);
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(events[0]!.prevHash).toBe(GENESIS_HASH);
    for (let i = 1; i < events.length; i += 1) expect(events[i]!.prevHash).toBe(events[i - 1]!.hash);
    expect(ledger.head()).toEqual({ seq: 6, hash: events[5]!.hash });
    expect(ledger.verify()).toEqual({ ok: true });
  });

  it("stores the event exactly as hashed", () => {
    const [event] = fullLedger().events();
    const content = {
      seq: event!.seq,
      type: event!.type,
      caseId: event!.caseId,
      timestamp: event!.timestamp,
      prevHash: event!.prevHash,
      payload: event!.payload,
    };
    expect(event!.hash).toBe(sha256Hex(canonicalJson(content)));
    expect(event!.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic regardless of payload key order", () => {
    const a = createEventLedger();
    const b = createEventLedger();
    a.append({ type: "red_flag_raised", caseId: CASE_ID, timestamp: T2, payload: { flagId: "f", code: "c", urgency: "urgent" } });
    b.append({ type: "red_flag_raised", caseId: CASE_ID, timestamp: T2, payload: { urgency: "urgent", code: "c", flagId: "f" } });
    expect(a.head()).toEqual(b.head());
  });

  it("returns frozen events and a fresh frozen copy each call", () => {
    const ledger = fullLedger();
    const events = ledger.events();
    expect(Object.isFrozen(events)).toBe(true);
    expect(Object.isFrozen(events[0])).toBe(true);
    expect(Object.isFrozen(events[0]!.payload)).toBe(true);
    expect(ledger.events()).not.toBe(events);
    expect(ledger.events()).toEqual(events);
    expect(() => { (events as LedgerEvent[]).push(events[0]!); }).toThrow(TypeError);
    expect(() => { (events[0] as { seq: number }).seq = 99; }).toThrow(TypeError);
  });

  it("refuses a second case id", () => {
    const ledger = fullLedger();
    const error = ledgerError(() =>
      ledger.append({ type: "evidence_read", caseId: OTHER_CASE_ID, payload: { evidenceId: "e", sourceId: "s", byteLength: 1 } }),
    );
    expect(error.code).toBe("case_mismatch");
  });

  it("refuses non-canonical timestamps", () => {
    for (const timestamp of ["2026-01-01T00:00:00Z", "2026-02-30T00:00:00.000Z", "not-a-date", "2026-01-01T00:00:00.000+05:30"]) {
      const error = ledgerError(() =>
        createEventLedger().append({ type: "intake_recorded", caseId: CASE_ID, timestamp, payload: { intakeId: "i", language: "en", answers: 1 } }),
      );
      expect(error.code).toBe("invalid_event");
    }
  });

  it("refuses unknown event types", () => {
    const forged = { type: "forged_event", caseId: CASE_ID, payload: {} } as unknown as CaseEventInput;
    expect(ledgerError(() => createEventLedger().append(forged)).code).toBe("invalid_event");
  });

  it("refuses payloads that are not canonical JSON", () => {
    const error = ledgerError(() =>
      createEventLedger().append({ type: "intake_recorded", caseId: CASE_ID, payload: { intakeId: "i", language: "en", answers: Number.NaN } }),
    );
    expect(error.code).toBe("invalid_event");
  });

  it("refuses payloads that are not plain objects", () => {
    const notAnObject = { type: "intake_recorded", caseId: CASE_ID, payload: [] } as unknown as CaseEventInput<"intake_recorded">;
    expect(ledgerError(() => createEventLedger().append(notAnObject)).code).toBe("invalid_event");
  });
});

describe("EventLedger clinical payloads", () => {
  it("seals clinician decisions and never stores their words", () => {
    const ledger = createEventLedger();
    const rationale = "patient reports crushing chest pain";
    const payload = { decisionId: "decision-1", actorId: "clinician-1", decision: "approve" as const, rationale };
    const event = ledger.append({ type: "clinician_decision", caseId: CASE_ID, timestamp: T5, payload });
    expect(event.payload).toEqual({ hashOnly: true, sha256: sha256Hex(canonicalJson(payload)) });
    const serialized = JSON.stringify(ledger.events());
    expect(serialized).not.toContain(rationale);
    expect(serialized).not.toContain("clinician-1");
    expect(serialized).not.toContain("approve");
  });

  it("seals signed artifacts", () => {
    const ledger = createEventLedger();
    const content = "refer to cardiology";
    const payload = { artifactId: "artifact-1", artifactKind: "referral" as const, actorId: "clinician-1", content };
    const event = ledger.append({ type: "artifact_signed", caseId: CASE_ID, timestamp: T6, payload });
    expect(event.payload).toEqual({ hashOnly: true, sha256: sha256Hex(canonicalJson(payload)) });
    expect(JSON.stringify(ledger.events())).not.toContain(content);
  });

  it("keeps structural payloads inline", () => {
    const event = createEventLedger().append({
      type: "evidence_read",
      caseId: CASE_ID,
      timestamp: T3,
      payload: { evidenceId: "evidence-1", sourceId: "source-1", byteLength: 3 },
    });
    expect(event.payload).toEqual({ evidenceId: "evidence-1", sourceId: "source-1", byteLength: 3 });
  });

  it("refuses a clinical event whose payload is not sealed", () => {
    const target = fullLedger().events()[4]!;
    const forged = rehash({
      ...target,
      seq: 1,
      prevHash: GENESIS_HASH,
      payload: { decisionId: "decision-1", actorId: "clinician-1", decision: "approve", rationale: "leaked" },
    } as unknown as LedgerEvent);
    expect(replay([forged]).verify()).toEqual({ ok: false, brokenAt: 1 });
  });
});

describe("EventLedger verify: tampering", () => {
  it("accepts the untouched chain", () => {
    expect(fullLedger().verify()).toEqual({ ok: true });
  });

  it("detects an edited payload", () => {
    const events = fullLedger().events();
    const target = events[1]!;
    const tampered = replaceAt(events, 1, { ...target, payload: { ...target.payload, urgency: "routine" } } as LedgerEvent);
    expect(replay(tampered).verify()).toEqual({ ok: false, brokenAt: 2 });
  });

  it("detects an edited hash", () => {
    const events = fullLedger().events();
    expect(replay(replaceAt(events, 2, { ...events[2]!, hash: "f".repeat(64) } as LedgerEvent)).verify()).toEqual({
      ok: false,
      brokenAt: 3,
    });
  });

  it("detects an edited prevHash", () => {
    const events = fullLedger().events();
    expect(replay(replaceAt(events, 3, { ...events[3]!, prevHash: "a".repeat(64) } as LedgerEvent)).verify()).toEqual({
      ok: false,
      brokenAt: 4,
    });
  });

  it("detects an edited timestamp", () => {
    const events = fullLedger().events();
    expect(replay(replaceAt(events, 0, { ...events[0]!, timestamp: T6 } as LedgerEvent)).verify()).toEqual({
      ok: false,
      brokenAt: 1,
    });
  });

  it("detects an injected field", () => {
    const events = fullLedger().events();
    const tampered = replaceAt(events, 2, { ...events[2]!, injected: "not signed" } as unknown as LedgerEvent);
    expect(replay(tampered).verify()).toEqual({ ok: false, brokenAt: 3 });
  });

  it("detects a rehashed event at the next link", () => {
    const events = fullLedger().events();
    const target = events[1]!;
    const edited = rehash({ ...target, payload: { ...target.payload, urgency: "routine" } } as LedgerEvent);
    expect(replay(replaceAt(events, 1, edited)).verify()).toEqual({ ok: false, brokenAt: 3 });
  });
});

describe("EventLedger verify: gaps", () => {
  it("detects a removed event and names the missing seq", () => {
    const events = fullLedger().events();
    expect(replay([events[0]!, ...events.slice(2)]).verify()).toEqual({ ok: false, brokenAt: 2 });
  });

  it("detects a duplicated event", () => {
    const events = fullLedger().events();
    expect(replay([events[0]!, events[1]!, events[1]!, ...events.slice(2)]).verify()).toEqual({
      ok: false,
      brokenAt: 3,
    });
  });

  it("detects reordering", () => {
    const events = fullLedger().events();
    expect(replay([events[0]!, events[2]!, events[1]!, ...events.slice(3)]).verify()).toEqual({
      ok: false,
      brokenAt: 2,
    });
  });

  it("detects a missing first event", () => {
    const events = fullLedger().events();
    expect(replay(events.slice(1)).verify()).toEqual({ ok: false, brokenAt: 1 });
  });

  it("cannot detect a truncated tail: a chain alone does not prove nothing was cut", () => {
    // Documented limit: anchor head().hash outside the ledger to catch this.
    expect(replay(fullLedger().events().slice(0, 3)).verify()).toEqual({ ok: true });
  });
});

describe("EventLedger rebuildCase", () => {
  it("projects a verified case", () => {
    const ledger = fullLedger();
    const projection = ledger.rebuildCase();
    expect(projection.caseId).toBe(CASE_ID);
    expect(projection.head).toEqual(ledger.head());
    expect(projection.events).toHaveLength(6);
    expect(projection.counts).toEqual({
      intake_recorded: 1,
      red_flag_raised: 1,
      evidence_read: 1,
      citation_verified: 1,
      clinician_decision: 1,
      artifact_signed: 1,
    });
    expect(projection.redFlags).toEqual([{ flagId: "flag-1", code: "chest_pain", urgency: "emergency" }]);
    expect(projection.evidenceRead).toEqual(["evidence-1"]);
    expect(projection.citations).toEqual([{ citationId: "citation-1", verdict: "supported" }]);
    expect(projection.clinicianDecisions).toBe(1);
    expect(projection.signedArtifacts).toBe(1);
    expect(projection.lastEventAt).toBe(T6);
  });

  it("returns an empty projection for an empty ledger", () => {
    const projection = createEventLedger().rebuildCase();
    expect(projection).toMatchObject({
      caseId: null,
      head: { seq: 0, hash: GENESIS_HASH },
      events: [],
      clinicianDecisions: 0,
      signedArtifacts: 0,
      lastEventAt: null,
    });
    expect(projection.counts).toEqual({
      intake_recorded: 0,
      red_flag_raised: 0,
      evidence_read: 0,
      citation_verified: 0,
      clinician_decision: 0,
      artifact_signed: 0,
    });
  });

  it("matches a ledger replayed from its own events", () => {
    const ledger = fullLedger();
    const replayed = replay(ledger.events());
    expect(replayed.head()).toEqual(ledger.head());
    expect(replayed.rebuildCase()).toEqual(ledger.rebuildCase());
  });

  it("continues the chain after replay", () => {
    const ledger = fullLedger();
    const replayed = replay(ledger.events());
    const next = replayed.append({
      type: "evidence_read",
      caseId: CASE_ID,
      timestamp: T7,
      payload: { evidenceId: "evidence-2", sourceId: "source-2", byteLength: 2 },
    });
    expect(next.seq).toBe(7);
    expect(next.prevHash).toBe(ledger.head().hash);
    expect(replayed.verify()).toEqual({ ok: true });
  });

  it("de-duplicates evidence in first-read order", () => {
    const ledger = createEventLedger();
    for (const evidenceId of ["e-2", "e-1", "e-2"]) {
      ledger.append({ type: "evidence_read", caseId: CASE_ID, payload: { evidenceId, sourceId: "s", byteLength: 1 } });
    }
    const projection = ledger.rebuildCase();
    expect(projection.evidenceRead).toEqual(["e-2", "e-1"]);
    expect(projection.counts.evidence_read).toBe(3);
  });

  it("refuses to project a tampered ledger", () => {
    const events = fullLedger().events();
    const target = events[1]!;
    const tampered = replaceAt(events, 1, { ...target, payload: { ...target.payload, urgency: "routine" } } as LedgerEvent);
    const error = ledgerError(() => replay(tampered).rebuildCase());
    expect(error.code).toBe("integrity");
    expect(error.brokenAt).toBe(2);
  });

  it("refuses to append to a broken ledger", () => {
    const events = fullLedger().events();
    const broken = replay([events[0]!, ...events.slice(2)]);
    expect(broken.verify()).toEqual({ ok: false, brokenAt: 2 });
    const error = ledgerError(() =>
      broken.append({ type: "evidence_read", caseId: CASE_ID, payload: { evidenceId: "e", sourceId: "s", byteLength: 1 } }),
    );
    expect(error.code).toBe("integrity");
    expect(error.brokenAt).toBe(2);
  });
});
