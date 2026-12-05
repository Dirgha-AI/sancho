import { CallSession, activeRedFlagPack } from "@sancho/core";
import { createReceipt, generateSigningKeyPair, verifyReceipt } from "@sancho/governance";
import { describe, expect, it } from "vitest";
import {
  CallProviderConfigError,
  LiveKitCallProvider,
  RecordingEgressNotConfiguredError,
  createCallProviderFromEnv,
  createLiveKitCallProvider,
  resolveLiveKitCallConfig,
} from "../src/providers/call.js";

// No network in this suite: the LiveKit adapter is never asked to create a
// room, delete one, or record. Construction refusal is the contract under
// test, plus one local join-token signature with synthetic credentials
// (JWT signing is offline by construction; the transport stub proves no
// request is attempted).
const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const CASE_ID = "22222222-2222-4222-8222-222222222222";
const ARTEFACT_ID = "consent-artefact-synthetic-1";
const ARTEFACT_DIGEST = "a".repeat(64);
const AT = "2026-12-05T12:00:00.000Z";
const SYNTHETIC_SECRET = "synthetic-secret-for-contract-test-only";

const fullEnv = {
  LIVEKIT_URL: "wss://calls.example.invalid",
  LIVEKIT_API_KEY: "synthetic-key",
  LIVEKIT_API_SECRET: SYNTHETIC_SECRET,
};

describe("LiveKit call provider construction gate", () => {
  it("refuses construction without each part of the config, naming what is missing and never a value", () => {
    const attempts: Array<Parameters<typeof createLiveKitCallProvider>[0]> = [
      { endpoint: "", apiKey: "synthetic-key", apiSecret: SYNTHETIC_SECRET },
      { endpoint: "wss://calls.example.invalid", apiKey: "  ", apiSecret: SYNTHETIC_SECRET },
      { endpoint: "wss://calls.example.invalid", apiKey: "synthetic-key", apiSecret: "" },
    ];
    for (const config of attempts) {
      try {
        createLiveKitCallProvider(config);
        throw new Error("expected construction to refuse");
      } catch (error) {
        expect(error).toBeInstanceOf(CallProviderConfigError);
        if (error instanceof CallProviderConfigError) {
          expect(error.missing.length).toBe(1);
          expect(error.message).not.toContain(SYNTHETIC_SECRET);
          expect(error.message).not.toContain("synthetic-key");
        }
      }
    }
  });

  it("resolves env: absent config is null, partial config fails closed by variable name", () => {
    expect(resolveLiveKitCallConfig({})).toBeNull();
    expect(createCallProviderFromEnv({})).toBeNull();
    expect(() => resolveLiveKitCallConfig({ LIVEKIT_API_KEY: "synthetic-key" })).toThrowError(
      CallProviderConfigError,
    );
    try {
      resolveLiveKitCallConfig({ LIVEKIT_API_KEY: "synthetic-key" });
      throw new Error("expected partial env to refuse");
    } catch (error) {
      if (error instanceof CallProviderConfigError) {
        expect(error.missing).toEqual(["LIVEKIT_URL", "LIVEKIT_API_SECRET"]);
        expect(error.message).not.toContain("synthetic-key");
      }
    }
    expect(() =>
      resolveLiveKitCallConfig({ ...fullEnv, LIVEKIT_URL: "https://user:pass@calls.example.invalid" }),
    ).toThrowError(CallProviderConfigError);
  });

  it("constructs from full synthetic env without any network call", () => {
    const fetchBefore = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("network must not be used");
    }) as typeof fetch;
    try {
      const provider = createCallProviderFromEnv(fullEnv);
      expect(provider).toBeInstanceOf(LiveKitCallProvider);
      expect(provider?.providerId).toBe("livekit");
    } finally {
      globalThis.fetch = fetchBefore;
    }
  });

  it("signs a join token locally for clinician and patient, and refuses recording until egress is configured", async () => {
    const fetchBefore = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("network must not be used");
    }) as typeof fetch;
    try {
      const provider = createLiveKitCallProvider({
        endpoint: "wss://calls.example.invalid",
        apiKey: "synthetic-key",
        apiSecret: SYNTHETIC_SECRET,
      });
      const clinician = await provider.issueJoinToken({
        sessionId: SESSION_ID,
        participantId: "clinician-1",
        role: "clinician",
      });
      expect(clinician.token.split(".")).toHaveLength(3);
      expect(clinician.token).not.toContain(SYNTHETIC_SECRET);
      const patient = await provider.issueJoinToken({
        sessionId: SESSION_ID,
        participantId: "patient-1",
        role: "patient",
      });
      expect(patient.token.split(".")).toHaveLength(3);
      await expect(
        provider.startRecording({
          sessionId: SESSION_ID,
          consentArtefactId: ARTEFACT_ID,
          consentArtefactDigest: ARTEFACT_DIGEST,
        }),
      ).rejects.toBeInstanceOf(RecordingEgressNotConfiguredError);
    } finally {
      globalThis.fetch = fetchBefore;
    }
  });
});

describe("signed call receipt over the clinician binding", () => {
  it("signs the binding into a verifiable governance receipt that binds consent by id and digest only", () => {
    const session = new CallSession({
      sessionId: SESSION_ID,
      caseId: CASE_ID,
      providerId: "livekit",
      createdAtISO: AT,
      redFlagPack: activeRedFlagPack(),
    });
    session.joinParticipant({ participantId: "patient-1", role: "patient", atISO: AT });
    session.joinParticipant({ participantId: "clinician-1", role: "clinician", atISO: AT });
    session.joinParticipant({ participantId: "observer-1", role: "observer", atISO: AT });
    session.bindConsent({ artefactId: ARTEFACT_ID, digest: ARTEFACT_DIGEST, atISO: AT, actorId: "patient-1" });
    session.start({ atISO: AT, actorId: "clinician-1", requestRecording: true });
    session.end({ atISO: AT, actorId: "clinician-1" });

    expect(() =>
      session.createReceiptBinding({ actorId: "observer-1", actorRole: "observer", atISO: AT }),
    ).toThrowError(expect.objectContaining({ code: "observer_cannot_sign" }));

    const binding = session.createReceiptBinding({
      actorId: "clinician-1",
      actorRole: "clinician",
      atISO: AT,
    });
    const signed = createReceipt(
      {
        receiptId: "33333333-3333-4333-8333-333333333333",
        timestamp: AT,
        actor: { type: "clinician", id: "clinician-1" },
        action: "call_completed",
        payload: binding,
        policy: { gate: "telemedicine-consent", version: "sancho-M4" },
        verdict: "ALLOW",
      },
      generateSigningKeyPair(),
    );
    expect(verifyReceipt(signed)).toBe(true);
    expect(signed.receipt.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(binding)).toContain(ARTEFACT_ID);
    expect(JSON.stringify(binding)).toContain(ARTEFACT_DIGEST);
  });
});
