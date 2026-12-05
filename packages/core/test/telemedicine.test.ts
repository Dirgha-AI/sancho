import { describe, expect, it } from "vitest";
import {
  activeRedFlagPack,
  bundledLanguagePacks,
  loadPackFixtures,
  packForLanguage,
  reviewPack,
  type LanguagePackManifest,
  type PackReviewer,
} from "../src/language/packs.js";
import {
  FAKE_SCRIPT_TEMPLATES,
  FakeCallProvider,
  FakeSttPort,
  FakeTtsPort,
  ScriptedVoiceAgentPipeline,
  TelemedicineError,
  CallSession,
  VoiceAgentPipelineError,
  findAdvicePattern,
  sha256Hex,
  startCallWithProvider,
  verifyCallChain,
  type RedFlagPack,
  type TranscriptSegment,
} from "../src/index.js";
import fixturesData from "../src/language/data/packs/fixtures.json" with { type: "json" };

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const CASE_ID = "22222222-2222-4222-8222-222222222222";
const ARTEFACT_ID = "consent-artefact-synthetic-1";
const ARTEFACT_DIGEST = "a".repeat(64);
const AT = "2026-12-05T12:00:00.000Z";
const fixtures = loadPackFixtures(fixturesData);
const reviewer: PackReviewer = { name: "Synthetic Clinician", credentials: "Synthetic MBBS", reviewedAt: "2026-12-05" };

function hiLatnPack(): LanguagePackManifest {
  const found = packForLanguage(bundledLanguagePacks, "hi-Latn");
  if (found === undefined) throw new Error("missing pack");
  return found;
}

/** The reviewed hi-Latn pack through the same review gate intake uses. */
function reviewedPack(): RedFlagPack {
  const outcome = reviewPack({ manifest: hiLatnPack(), fixtures, reviewer });
  if (!outcome.ok) throw new Error("expected a passing review");
  return activeRedFlagPack([outcome.pack]);
}

function newSession(pack: RedFlagPack = activeRedFlagPack()): CallSession {
  return new CallSession({
    sessionId: SESSION_ID,
    caseId: CASE_ID,
    providerId: "fake-call-provider",
    createdAtISO: AT,
    redFlagPack: pack,
  });
}

function joinedSession(pack?: RedFlagPack): CallSession {
  const session = newSession(pack);
  session.joinParticipant({ participantId: "patient-1", role: "patient", atISO: AT });
  session.joinParticipant({ participantId: "clinician-1", role: "clinician", atISO: AT });
  session.joinParticipant({ participantId: "observer-1", role: "observer", atISO: AT });
  return session;
}

function segment(overrides: Partial<TranscriptSegment> = {}): TranscriptSegment {
  return {
    segmentId: "segment-1",
    speakerId: "patient-1",
    speakerRole: "patient",
    asrProvider: "fake-whisper",
    asrModel: "small (hi)",
    languageTag: "hi-Latn",
    packId: "hi-Latn",
    packReviewState: "machine_draft",
    startedAtISO: "2026-12-05T12:01:00.000Z",
    endedAtISO: "2026-12-05T12:01:05.000Z",
    text: "mujhe seene mein dard ho raha hai",
    ...overrides,
  };
}

function endedSession(withConsent: boolean): CallSession {
  const session = joinedSession();
  if (withConsent) {
    session.bindConsent({ artefactId: ARTEFACT_ID, digest: ARTEFACT_DIGEST, atISO: AT, actorId: "patient-1" });
  }
  session.start({ atISO: AT, actorId: "clinician-1", requestRecording: withConsent });
  session.end({ atISO: AT, actorId: "clinician-1" });
  return session;
}

describe("chain hash", () => {
  it("matches the published SHA-256 test vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("call session lifecycle", () => {
  it("runs create, join by role, start and end with a verifiable hash chain", () => {
    const session = endedSession(false);
    const record = session.snapshot();
    expect(record.status).toBe("ended");
    expect(record.participants.map((p) => p.role)).toEqual(["patient", "clinician", "observer"]);
    expect(record.events.map((e) => e.type)).toEqual([
      "created",
      "participant_joined",
      "participant_joined",
      "participant_joined",
      "session_started",
      "call_ended",
    ]);
    expect(verifyCallChain(record)).toBe(true);
  });

  it("detects a tampered event when the chain is re-verified", () => {
    const session = endedSession(false);
    const record = session.snapshot();
    const tampered = {
      ...record,
      events: record.events.map((event, index) =>
        index === 1 ? { ...event, detail: "clinician" } : event,
      ),
    };
    expect(verifyCallChain(tampered)).toBe(false);
  });

  it("refuses duplicate joins, unknown leavers, segments before start and actions after end", () => {
    const session = newSession();
    session.joinParticipant({ participantId: "patient-1", role: "patient", atISO: AT });
    expect(() =>
      session.joinParticipant({ participantId: "patient-1", role: "patient", atISO: AT }),
    ).toThrowError(TelemedicineError);
    expect(() => session.leaveParticipant({ participantId: "ghost", atISO: AT })).toThrowError(
      expect.objectContaining({ code: "participant_not_found" }),
    );
    expect(() => session.appendSegment(segment(), AT)).toThrowError(
      expect.objectContaining({ code: "session_not_active" }),
    );
    session.start({ atISO: AT, actorId: "patient-1", requestRecording: false });
    session.end({ atISO: AT, actorId: "patient-1" });
    expect(() => session.joinParticipant({ participantId: "late", role: "patient", atISO: AT })).toThrowError(
      expect.objectContaining({ code: "session_already_ended" }),
    );
  });

  it("carries full source tags on every segment and rejects an unknown speaker", () => {
    const session = joinedSession();
    session.start({ atISO: AT, actorId: "clinician-1", requestRecording: false });
    const screening = session.appendSegment(segment(), AT);
    expect(screening.state).toBe("unclear");
    const stored = session.snapshot().segments[0];
    expect(stored).toMatchObject({
      asrProvider: "fake-whisper",
      asrModel: "small (hi)",
      languageTag: "hi-Latn",
      packId: "hi-Latn",
      packReviewState: "machine_draft",
      speakerRole: "patient",
      startedAtISO: "2026-12-05T12:01:00.000Z",
      endedAtISO: "2026-12-05T12:01:05.000Z",
    });
    expect(() =>
      session.appendSegment(segment({ segmentId: "segment-2", speakerId: "ghost" }), AT),
    ).toThrowError(expect.objectContaining({ code: "speaker_not_joined" }));
    expect(() =>
      session.appendSegment(segment({ segmentId: "segment-3", speakerRole: "clinician" }), AT),
    ).toThrowError(expect.objectContaining({ code: "speaker_role_mismatch" }));
  });
});

describe("consent before media", () => {
  it("without an artefact the session runs unrecorded and the provider is never asked to record", async () => {
    const fetchBefore = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("network must not be used");
    }) as typeof fetch;
    try {
      const session = joinedSession();
      const provider = new FakeCallProvider();
      const result = await startCallWithProvider({
        session,
        provider,
        actorId: "clinician-1",
        atISO: AT,
        requestRecording: true,
      });
      expect(result.state).toBe("started");
      expect(result.recordingState).toBe("not_recorded");
      expect(provider.recordingStarts).toEqual([]);
      const record = session.snapshot();
      expect(record.recordingState).toBe("not_recorded");
      expect(record.everRecorded).toBe(false);
      expect(record.events.some((e) => e.type === "recording_refused" && e.detail === "consent_required")).toBe(true);
      expect(verifyCallChain(record)).toBe(true);
    } finally {
      globalThis.fetch = fetchBefore;
    }
  });

  it("with an artefact bound by id and digest, recording starts at the provider under that reference only", async () => {
    const session = joinedSession();
    session.bindConsent({ artefactId: ARTEFACT_ID, digest: ARTEFACT_DIGEST, atISO: AT, actorId: "patient-1" });
    const provider = new FakeCallProvider();
    const result = await startCallWithProvider({
      session,
      provider,
      actorId: "clinician-1",
      atISO: AT,
      requestRecording: true,
    });
    expect(result.recordingState).toBe("recording");
    expect(provider.recordingStarts).toEqual([
      { sessionId: SESSION_ID, consentArtefactId: ARTEFACT_ID, consentArtefactDigest: ARTEFACT_DIGEST },
    ]);
    const record = session.snapshot();
    expect(record.consentRef).toEqual({ artefactId: ARTEFACT_ID, digest: ARTEFACT_DIGEST });
    expect(record.everRecorded).toBe(true);
    expect(record.events.some((e) => e.type === "recording_started")).toBe(true);
  });

  it("binds consent only from the joined patient, only once, and validates the digest shape", () => {
    const session = joinedSession();
    expect(() =>
      session.bindConsent({ artefactId: ARTEFACT_ID, digest: ARTEFACT_DIGEST, atISO: AT, actorId: "clinician-1" }),
    ).toThrowError(expect.objectContaining({ code: "consent_actor_not_patient" }));
    expect(() =>
      session.bindConsent({ artefactId: ARTEFACT_ID, digest: "not-hex", atISO: AT, actorId: "patient-1" }),
    ).toThrow();
    session.bindConsent({ artefactId: ARTEFACT_ID, digest: ARTEFACT_DIGEST, atISO: AT, actorId: "patient-1" });
    expect(() =>
      session.bindConsent({ artefactId: "artefact-2", digest: ARTEFACT_DIGEST, atISO: AT, actorId: "patient-1" }),
    ).toThrowError(expect.objectContaining({ code: "consent_already_bound" }));
  });
});

describe("receipt signing roles", () => {
  it("an observer cannot sign, a patient cannot sign, and only a joined clinician produces the binding", () => {
    const session = endedSession(true);
    expect(() =>
      session.createReceiptBinding({ actorId: "observer-1", actorRole: "observer", atISO: AT }),
    ).toThrowError(expect.objectContaining({ code: "observer_cannot_sign" }));
    expect(() =>
      session.createReceiptBinding({ actorId: "patient-1", actorRole: "patient", atISO: AT }),
    ).toThrowError(expect.objectContaining({ code: "only_clinician_can_sign" }));

    const binding = session.createReceiptBinding({
      actorId: "clinician-1",
      actorRole: "clinician",
      atISO: AT,
    });
    expect(binding.actorRole).toBe("clinician");
    expect(binding.consentArtefactId).toBe(ARTEFACT_ID);
    expect(binding.consentArtefactDigest).toBe(ARTEFACT_DIGEST);
    expect(binding.sessionHeadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(binding).sort()).toEqual(
      [
        "actorId",
        "actorRole",
        "caseId",
        "consentArtefactDigest",
        "consentArtefactId",
        "createdAtISO",
        "eventCount",
        "everRecorded",
        "recordingState",
        "sessionHeadHash",
        "sessionId",
      ].sort(),
    );
  });

  it("refuses a receipt before the call ends", () => {
    const session = joinedSession();
    session.start({ atISO: AT, actorId: "clinician-1", requestRecording: false });
    expect(() =>
      session.createReceiptBinding({ actorId: "clinician-1", actorRole: "clinician", atISO: AT }),
    ).toThrowError(expect.objectContaining({ code: "receipt_session_not_ended" }));
  });
});

describe("red-flag screening from call transcripts", () => {
  it("escalates exactly like intake once the pack is clinician-reviewed", () => {
    const session = joinedSession(reviewedPack());
    session.start({ atISO: AT, actorId: "clinician-1", requestRecording: false });
    const screening = session.appendSegment(
      segment({ packReviewState: "clinician_reviewed" }),
      AT,
    );
    expect(screening.state).toBe("triggered");
    expect(screening.action).toBe("emergency");
    expect(session.snapshot().screening.action).toBe("emergency");
  });

  it("fail-closes to unclear with the bundled machine-draft pack", () => {
    const session = joinedSession();
    session.start({ atISO: AT, actorId: "clinician-1", requestRecording: false });
    const screening = session.appendSegment(segment(), AT);
    expect(screening.state).toBe("unclear");
    expect(screening.action).toBe("clinician_review_unclear");
  });
});

describe("low-bandwidth fallback", () => {
  it("provider failure degrades to call_unavailable and intake still completes with screening", async () => {
    const session = joinedSession(reviewedPack());
    const provider = new FakeCallProvider({ failCreateRoom: true, failMessage: "synthetic provider failure" });
    const result = await startCallWithProvider({
      session,
      provider,
      actorId: "clinician-1",
      atISO: AT,
      requestRecording: false,
    });
    expect(result.state).toBe("call_unavailable: synthetic provider failure");
    expect(result.fallbackReason).toBe("call_unavailable: synthetic provider failure");
    expect(session.snapshot().status).toBe("fallback");
    expect(session.snapshot().fallbackReason).toBe("call_unavailable: synthetic provider failure");

    const screening = session.appendSegment(segment({ packReviewState: "clinician_reviewed" }), AT);
    expect(screening.action).toBe("emergency");
    session.end({ atISO: AT, actorId: "clinician-1" });
    expect(verifyCallChain(session.snapshot())).toBe(true);
  });
});

describe("scripted voice-agent pipeline", () => {
  function pipeline() {
    const stt = new FakeSttPort({
      provider: "fake-whisper",
      model: "small (hi)",
      transcript: "mujhe seene mein dard ho raha hai",
      languageTag: "hi-Latn",
    });
    const tts = new FakeTtsPort();
    return { stt, tts, agent: new ScriptedVoiceAgentPipeline({ stt, tts }) };
  }

  const turn = {
    audioRef: "synthetic-audio-1",
    languageTag: "hi-Latn",
    segmentId: "segment-1",
    speakerId: "patient-1",
    speakerRole: "patient" as const,
    startedAtISO: "2026-12-05T12:01:00.000Z",
    endedAtISO: "2026-12-05T12:01:05.000Z",
  };

  it("tags the segment from the pack, screens it, and speaks only an allow-listed template", () => {
    const { stt, tts, agent } = pipeline();
    const result = agent.runTurn({
      ...turn,
      pack: hiLatnPack(),
      redFlagPack: reviewedPack(),
      templates: FAKE_SCRIPT_TEMPLATES,
      templateId: "emergency_prompt",
    });
    expect(result.segment).toMatchObject({
      asrProvider: "fake-whisper",
      packId: "hi-Latn",
      packReviewState: "machine_draft",
      speakerRole: "patient",
    });
    expect(result.screening.action).toBe("emergency");
    expect(result.spokenPrompt.text).toBe("Please call 112 now, or go to the nearest hospital.");
    expect(tts.spoken).toEqual([
      { text: "Please call 112 now, or go to the nearest hospital.", languageTag: "hi-Latn" },
    ]);
    expect(stt.calls).toEqual([{ audioRef: "synthetic-audio-1", languageTag: "hi-Latn" }]);
  });

  it("refuses a template that is not in the allow-list before speaking", () => {
    const { tts, agent } = pipeline();
    expect(() =>
      agent.runTurn({
        ...turn,
        pack: hiLatnPack(),
        redFlagPack: reviewedPack(),
        templates: FAKE_SCRIPT_TEMPLATES,
        templateId: "free_form_reply",
      }),
    ).toThrowError(expect.objectContaining({ code: "template_not_in_allowlist" }));
    expect(() =>
      agent.runTurn({
        ...turn,
        pack: hiLatnPack(),
        redFlagPack: reviewedPack(),
        templates: FAKE_SCRIPT_TEMPLATES,
        templateId: "free_form_reply",
      }),
    ).toThrowError(VoiceAgentPipelineError);
    expect(tts.spoken).toEqual([]);
  });

  it("refuses advice-shaped template text and keeps the bundled fake templates clean", () => {
    const { tts, agent } = pipeline();
    for (const template of FAKE_SCRIPT_TEMPLATES) {
      expect(findAdvicePattern(template.text)).toBeNull();
    }
    expect(findAdvicePattern("You have a diagnosis of flu. Take 500 mg twice daily.")).not.toBeNull();
    expect(() =>
      agent.runTurn({
        ...turn,
        pack: hiLatnPack(),
        redFlagPack: reviewedPack(),
        templates: [{ id: "bad", text: "Take one tablet now." }],
        templateId: "bad",
      }),
    ).toThrowError(expect.objectContaining({ code: "template_contains_advice" }));
    expect(tts.spoken).toEqual([]);
  });
});
