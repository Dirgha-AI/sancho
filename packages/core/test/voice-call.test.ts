import { describe, expect, it } from "vitest";
import {
  CallEventSchema,
  CallRecordSchema,
  VoiceCallTransitionError,
  canEnterIntake,
  requiresClinician,
  transitionCall,
  type CallEvent,
  type CallRecord,
  type CallState,
} from "../src/voice/call.js";

const CALL_ID = "6f1c1f7e-7b1a-4c3e-9d2a-0b1c2d3e4f5a";
const CASE_ID = "11111111-1111-4111-8111-111111111111";
const CONSENT_ID = "22222222-2222-4222-8222-222222222222";
const UUID_V1 = "6f1c1f7e-7b1a-1c3e-9d2a-0b1c2d3e4f5a";
const TENANT_ID = "synthetic-clinic";
const T0 = "2026-12-08T10:00:00.000Z";
const T1 = "2026-12-08T10:00:01.000Z";
const T2 = "2026-12-08T10:00:02.000Z";
const T3 = "2026-12-08T10:00:03.000Z";
const T4 = "2026-12-08T10:00:04.000Z";
const T5 = "2026-12-08T10:00:05.000Z";
const T6 = "2026-12-08T10:00:06.000Z";

function rawCall(overrides: object = {}): Record<string, unknown> {
  return {
    id: CALL_ID,
    tenantOrganizationId: TENANT_ID,
    caseId: CASE_ID,
    direction: "inbound",
    state: "initiated",
    languageTag: "en-IN",
    recordingEnabled: false,
    createdAt: T0,
    updatedAt: T0,
    metadata: {
      callId: "synthetic-call-1",
      room: "synthetic-room-1",
      providerCallId: "provider-call-1",
    },
    ...overrides,
  };
}

function callRecord(overrides: Partial<CallRecord> = {}): CallRecord {
  return CallRecordSchema.parse(rawCall(overrides));
}

function expectTransitionError(record: CallRecord, event: CallEvent, now: string): void {
  let caught: unknown;
  try {
    transitionCall(record, event, now);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(VoiceCallTransitionError);
  expect(caught).toMatchObject({
    name: "VoiceCallTransitionError",
    code: "invalid_transition",
    message: "Invalid voice call transition",
  });
}

const ALL_EVENTS: readonly CallEvent[] = [
  { type: "notice_acknowledged" },
  { type: "consent_granted", consentId: CONSENT_ID },
  { type: "consent_denied" },
  { type: "intake_started" },
  { type: "red_flag_detected", flagId: "en-chest-pain" },
  { type: "transfer_requested", target: { kind: "human" } },
  { type: "brief_ready" },
  { type: "approval_recorded" },
  { type: "closed" },
  { type: "failed", reasonCode: "provider_error" },
];

describe("voice call contracts", () => {
  it("takes a valid inbound call from notice through approval to closed", () => {
    const initiated = callRecord();
    let record = transitionCall(initiated, { type: "notice_acknowledged" }, T1);
    expect(record.state).toBe("consent_pending");

    expect(canEnterIntake(record)).toBe(false);
    record = transitionCall(record, { type: "consent_granted", consentId: CONSENT_ID }, T2);
    expect(record.state).toBe("intake");
    expect(record.consentId).toBe(CONSENT_ID);
    expect(canEnterIntake(record)).toBe(false);

    // Transports may confirm intake separately; the confirmation cannot skip or undo consent.
    record = transitionCall(record, { type: "intake_started" }, T3);
    expect(record.state).toBe("intake");
    expect(canEnterIntake(record)).toBe(false);

    record = transitionCall(record, { type: "brief_ready" }, T4);
    expect(record.state).toBe("brief_ready");

    record = transitionCall(record, { type: "approval_recorded" }, T5);
    expect(record.state).toBe("approval_pending");

    record = transitionCall(record, { type: "closed" }, T6);
    expect(record).toMatchObject({
      id: CALL_ID,
      tenantOrganizationId: TENANT_ID,
      caseId: CASE_ID,
      direction: "inbound",
      state: "closed",
      consentId: CONSENT_ID,
      recordingEnabled: false,
      createdAt: T0,
      updatedAt: T6,
    });
    expect(initiated.state).toBe("initiated");
    expect(initiated.updatedAt).toBe(T0);
  });

  it("closes the call when consent is denied", () => {
    const record = transitionCall(
      callRecord({ state: "consent_pending" }),
      { type: "consent_denied" },
      T1,
    );
    expect(record.state).toBe("closed");
    expect(record.consentId).toBeUndefined();
    expect(record.failureCode).toBeUndefined();
  });

  it("rejects intake before a consent grant", () => {
    expectTransitionError(callRecord({ state: "consent_pending" }), { type: "intake_started" }, T1);
    expectTransitionError(
      callRecord({ state: "notice_pending", consentId: CONSENT_ID }),
      { type: "intake_started" },
      T1,
    );
  });

  it("starts intake when consent was recorded out of band", () => {
    const record = callRecord({ state: "consent_pending", consentId: CONSENT_ID });
    expect(canEnterIntake(record)).toBe(true);
    expect(transitionCall(record, { type: "intake_started" }, T1).state).toBe("intake");
  });

  it("allows emergency escalation only from intake", () => {
    const states: readonly CallState[] = ["initiated", "consent_pending", "brief_ready", "clinician_transfer"];
    for (const state of states) {
      expectTransitionError(
        callRecord({ state, consentId: CONSENT_ID }),
        { type: "red_flag_detected", flagId: "en-chest-pain" },
        T1,
      );
    }

    const escalated = transitionCall(
      callRecord({ state: "intake", consentId: CONSENT_ID }),
      { type: "red_flag_detected", flagId: "en-chest-pain" },
      T1,
    );
    expect(escalated.state).toBe("emergency_escalation");
  });

  it("allows approval only after the brief is ready", () => {
    const states: readonly CallState[] = ["intake", "clinician_transfer", "consent_pending"];
    for (const state of states) {
      expectTransitionError(
        callRecord({ state, consentId: CONSENT_ID }),
        { type: "approval_recorded" },
        T1,
      );
    }
  });

  it("treats closed and failed as terminal for every event", () => {
    const terminalRecords: readonly CallRecord[] = [
      callRecord({ state: "closed", consentId: CONSENT_ID }),
      callRecord({ state: "failed", consentId: CONSENT_ID, failureCode: "timeout" }),
    ];
    for (const record of terminalRecords) {
      for (const event of ALL_EVENTS) {
        expectTransitionError(record, event, T1);
      }
    }
  });

  it("never lets an event enable or disable recording", () => {
    const cases: ReadonlyArray<{
      state: CallState;
      event: CallEvent;
      consentId?: string;
    }> = [
      { state: "initiated", event: { type: "notice_acknowledged" } },
      { state: "consent_pending", event: { type: "consent_granted", consentId: CONSENT_ID } },
      { state: "consent_pending", event: { type: "consent_denied" } },
      {
        state: "consent_pending",
        event: { type: "intake_started" },
        consentId: CONSENT_ID,
      },
      {
        state: "intake",
        event: { type: "red_flag_detected", flagId: "en-chest-pain" },
        consentId: CONSENT_ID,
      },
      {
        state: "intake",
        event: { type: "transfer_requested", target: { kind: "queue" } },
        consentId: CONSENT_ID,
      },
      { state: "intake", event: { type: "brief_ready" }, consentId: CONSENT_ID },
      { state: "brief_ready", event: { type: "approval_recorded" }, consentId: CONSENT_ID },
      { state: "intake", event: { type: "closed" }, consentId: CONSENT_ID },
      { state: "intake", event: { type: "failed", reasonCode: "transport_error" }, consentId: CONSENT_ID },
    ];

    for (const fixture of cases) {
      for (const recordingEnabled of [false, true]) {
        const record = callRecord({
          state: fixture.state,
          consentId: fixture.consentId,
          recordingEnabled,
        });
        const transitioned = transitionCall(record, fixture.event, T1);
        expect(transitioned.recordingEnabled).toBe(recordingEnabled);

        const eventWithRecordingPolicy = {
          ...fixture.event,
          recordingEnabled: !recordingEnabled,
        } as unknown as CallEvent;
        expectTransitionError(record, eventWithRecordingPolicy, T1);
      }
    }
  });

  it("validates UUIDs, tenant identifiers and the recording default", () => {
    expect(CallRecordSchema.safeParse(rawCall({ id: UUID_V1 })).success).toBe(false);
    expect(CallRecordSchema.safeParse(rawCall({ caseId: UUID_V1 })).success).toBe(false);
    expect(CallRecordSchema.safeParse(rawCall({ consentId: UUID_V1 })).success).toBe(false);

    for (const tenantOrganizationId of ["ab", "Bad Tenant", "bad tenant", ""]) {
      expect(CallRecordSchema.safeParse(rawCall({ tenantOrganizationId })).success).toBe(false);
    }
    expect(CallRecordSchema.safeParse(rawCall({ tenantOrganizationId: TENANT_ID })).success).toBe(true);

    const { recordingEnabled: _recordingEnabled, ...withoutRecordingPolicy } = rawCall();
    expect(CallRecordSchema.parse(withoutRecordingPolicy).recordingEnabled).toBe(false);
  });

  it("keeps metadata strict and limited to opaque transport identifiers", () => {
    expect(
      CallRecordSchema.safeParse(
        rawCall({
          metadata: {
            callId: "synthetic-call-1",
            patientName: "Synthetic Patient",
          },
        }),
      ).success,
    ).toBe(false);
    expect(
      CallRecordSchema.safeParse(rawCall({ metadata: { room: "patient free text" } })).success,
    ).toBe(false);
    expect(
      CallRecordSchema.safeParse(rawCall({ metadata: { providerCallId: "provider-call-1" } })).success,
    ).toBe(true);
  });

  it("rejects free-text flags, free-text failures and unknown event fields", () => {
    expect(CallEventSchema.safeParse({ type: "red_flag_detected", flagId: "chest pain" }).success).toBe(false);
    expect(CallEventSchema.safeParse({ type: "red_flag_detected", flagId: "en-chest-pain" }).success).toBe(true);
    expect(CallEventSchema.safeParse({ type: "failed", reasonCode: "something happened" }).success).toBe(false);
    expect(CallEventSchema.safeParse({ type: "failed", reasonCode: "timeout" }).success).toBe(true);
    expect(
      CallEventSchema.safeParse({ type: "transfer_requested", target: { kind: "bot" } }).success,
    ).toBe(false);
    expect(
      CallEventSchema.safeParse({ type: "brief_ready", transcript: "synthetic transcript" }).success,
    ).toBe(false);
  });

  it("reports clinician-owned states without treating terminal states as active work", () => {
    const expected: Readonly<Record<CallState, boolean>> = {
      initiated: false,
      ringing: false,
      notice_pending: false,
      consent_pending: false,
      intake: false,
      emergency_escalation: true,
      clinician_transfer: true,
      brief_ready: true,
      approval_pending: true,
      closed: false,
      failed: false,
    };
    for (const state of Object.keys(expected) as CallState[]) {
      expect(requiresClinician(callRecord({ state, consentId: CONSENT_ID }))).toBe(expected[state]);
    }
  });

  it("is pure and rejects invalid or backwards timestamps", () => {
    const record = callRecord({ state: "consent_pending", consentId: CONSENT_ID });
    const snapshot = JSON.parse(JSON.stringify(record)) as CallRecord;
    const transitioned = transitionCall(record, { type: "intake_started" }, T1);

    expect(record).toEqual(snapshot);
    expect(transitioned).not.toBe(record);
    expect(transitioned.metadata).not.toBe(record.metadata);
    expectTransitionError(record, { type: "intake_started" }, "not-an-instant");
    expectTransitionError(record, { type: "intake_started" }, "2026-12-08T09:59:59.000Z");
  });
});
