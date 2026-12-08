import { createCaseId, createConsentId, type CaseRecord, type ConsentRecord } from "@sancho/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

/**
 * Every identifier and secret below is synthetic. LiveKit is mocked, so no
 * request leaves this process and no real room or token is ever created.
 *
 * The invariants under test:
 *  - a missing LiveKit configuration is 503 `provider_unconfigured`;
 *  - the case must exist (404) and belong to the caller's tenant (403);
 *  - both consent ids must name granted records on THAT case, not merely
 *    somewhere in the organization;
 *  - no token is issued until every check has passed;
 *  - the room name and participant identity are opaque and stable, and never
 *    contain the raw case id.
 */
const livekitMock = vi.hoisted(() => ({
  createRoom: vi.fn<(input: Record<string, unknown>) => Promise<unknown>>(),
  toJwt: vi.fn<() => Promise<string>>(),
  addGrant: vi.fn<(grant: Record<string, unknown>) => void>(),
  tokens: [] as { identity?: string; name?: string }[],
}));

vi.mock("livekit-server-sdk", () => {
  class RoomServiceClient {
    readonly createRoom = livekitMock.createRoom;
    constructor(_url: string, _apiKey: string, _apiSecret: string) {}
  }
  class AccessToken {
    readonly addGrant = livekitMock.addGrant;
    readonly toJwt = livekitMock.toJwt;
    constructor(
      _apiKey: string,
      _apiSecret: string,
      options: { identity?: string; name?: string } = {},
    ) {
      livekitMock.tokens.push({ identity: options.identity, name: options.name });
    }
  }
  return { RoomServiceClient, AccessToken };
});

const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const ISSUER = "sancho-voice-test";
const AT = "2026-11-18T10:00:00.000Z";
const LIVEKIT = {
  url: "ws://livekit.internal:7880",
  apiKey: "synthetic-livekit-key",
  apiSecret: "synthetic-livekit-secret-0123456789abcdef",
} as const;

type App = ReturnType<typeof createApp>;

function bearer(organizationId: string): string {
  return `Bearer ${signJwtForTests({ secret: SECRET, issuer: ISSUER, organizationId })}`;
}

function consent(kind: "cloud_processing" | "microphone", granted = true): ConsentRecord {
  return { id: createConsentId(), kind, granted, recordedAtISO: AT, language: "en" };
}

function makeCase(consents: readonly ConsentRecord[]): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: AT,
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [...consents],
    answers: [],
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  };
}

interface CaseFixture {
  readonly record: CaseRecord;
  readonly cloudConsentId: string;
  readonly microphoneConsentId: string;
}

/** A stored-shape case carrying both consents the voice lane requires. */
function caseWithVoiceConsents(): CaseFixture {
  const cloud = consent("cloud_processing");
  const microphone = consent("microphone");
  return {
    record: makeCase([cloud, microphone]),
    cloudConsentId: cloud.id,
    microphoneConsentId: microphone.id,
  };
}

function sessionBody(
  caseId: string,
  cloudConsentId: string,
  microphoneConsentId: string,
): Record<string, unknown> {
  return { caseId, languageTag: "en", consentId: cloudConsentId, microphoneConsentId };
}

function liveApp(store: MemoryCaseStore): App {
  return createApp(
    { demoMode: false, jwtSecret: SECRET, jwtIssuer: ISSUER, livekit: LIVEKIT, voiceEnabled: true },
    { store },
  );
}

async function postSession(
  app: App,
  body: unknown,
  organizationId: string | undefined,
): Promise<Response> {
  return app.request("/v1/voice/session", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(organizationId === undefined ? {} : { authorization: bearer(organizationId) }),
    },
    body: JSON.stringify(body),
  });
}

/** Fails unless no room was created and no token was minted. */
function expectNoSessionIssued(): void {
  expect(livekitMock.createRoom).not.toHaveBeenCalled();
  expect(livekitMock.toJwt).not.toHaveBeenCalled();
  expect(livekitMock.tokens).toHaveLength(0);
}

beforeEach(() => {
  livekitMock.createRoom.mockReset();
  livekitMock.createRoom.mockResolvedValue({});
  livekitMock.toJwt.mockReset();
  livekitMock.toJwt.mockResolvedValue("synthetic-livekit-token");
  livekitMock.addGrant.mockReset();
  livekitMock.tokens.length = 0;
});

describe("POST /v1/voice/session", () => {
  it("returns 503 provider_unconfigured when LiveKit is not configured", async () => {
    const store = new MemoryCaseStore();
    const fixture = caseWithVoiceConsents();
    await store.upsert(fixture.record, "org-a");
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET, jwtIssuer: ISSUER, livekit: null },
      { store },
    );

    const response = await postSession(
      app,
      sessionBody(fixture.record.id, fixture.cloudConsentId, fixture.microphoneConsentId),
      "org-a",
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "provider_unconfigured" }) }),
    );
    expectNoSessionIssued();
  });

  it("returns 404 when the case does not exist", async () => {
    const store = new MemoryCaseStore();
    const app = liveApp(store);
    const unknown = caseWithVoiceConsents();

    const response = await postSession(
      app,
      sessionBody(createCaseId(), unknown.cloudConsentId, unknown.microphoneConsentId),
      "org-a",
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "not_found" }) }),
    );
    expectNoSessionIssued();
  });

  it("denies a cross-tenant case before issuing a session", async () => {
    const store = new MemoryCaseStore();
    const fixture = caseWithVoiceConsents();
    await store.upsert(fixture.record, "org-a");
    const app = liveApp(store);

    const response = await postSession(
      app,
      sessionBody(fixture.record.id, fixture.cloudConsentId, fixture.microphoneConsentId),
      "org-b",
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "tenant_access_denied" }) }),
    );
    expectNoSessionIssued();
  });

  it("refuses a cloud-processing consent that belongs to another case in the same organization", async () => {
    const store = new MemoryCaseStore();
    const target = makeCase([consent("microphone")]);
    const other = caseWithVoiceConsents();
    await store.upsert(target, "org-a");
    await store.upsert(other.record, "org-a");
    const app = liveApp(store);

    const response = await postSession(
      app,
      sessionBody(target.id, other.cloudConsentId, target.consents[0]?.id ?? createConsentId()),
      "org-a",
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "consent_required" }) }),
    );
    expectNoSessionIssued();
  });

  it("refuses a microphone consent that belongs to another case in the same organization", async () => {
    const store = new MemoryCaseStore();
    const target = makeCase([consent("cloud_processing")]);
    const other = caseWithVoiceConsents();
    await store.upsert(target, "org-a");
    await store.upsert(other.record, "org-a");
    const app = liveApp(store);

    const response = await postSession(
      app,
      sessionBody(target.id, target.consents[0]?.id ?? createConsentId(), other.microphoneConsentId),
      "org-a",
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "consent_required" }) }),
    );
    expectNoSessionIssued();
  });

  it("refuses a same-case consent that is not granted", async () => {
    const store = new MemoryCaseStore();
    const cloud = consent("cloud_processing", false);
    const microphone = consent("microphone");
    const target = makeCase([cloud, microphone]);
    await store.upsert(target, "org-a");
    const app = liveApp(store);

    const response = await postSession(app, sessionBody(target.id, cloud.id, microphone.id), "org-a");

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "consent_required" }) }),
    );
    expectNoSessionIssued();
  });

  it("issues a token only after the checks, with opaque stable identifiers", async () => {
    const store = new MemoryCaseStore();
    const fixture = caseWithVoiceConsents();
    await store.upsert(fixture.record, "org-a");
    const app = liveApp(store);
    const body = sessionBody(fixture.record.id, fixture.cloudConsentId, fixture.microphoneConsentId);

    const first = await postSession(app, body, "org-a");
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      url: string;
      token: string;
      room: string;
      expiresAtISO: string;
      model: string;
    };

    expect(firstBody.token).toBe("synthetic-livekit-token");
    expect(firstBody.model).toBe("local-scripted");
    expect(typeof firstBody.url).toBe("string");
    expect(firstBody.url.length).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(firstBody.expiresAtISO))).toBe(false);
    expect(livekitMock.createRoom).toHaveBeenCalledTimes(1);
    expect(livekitMock.createRoom.mock.calls[0]?.[0]).toMatchObject({ name: firstBody.room });
    expect(livekitMock.toJwt).toHaveBeenCalledTimes(1);

    // The room name and participant identity are not the raw case id.
    expect(firstBody.room).not.toContain(fixture.record.id);
    expect(firstBody.room.toLowerCase()).not.toContain(fixture.record.id.replaceAll("-", "").toLowerCase());
    const firstIdentity = livekitMock.tokens[0]?.identity;
    expect(typeof firstIdentity).toBe("string");
    expect(firstIdentity).not.toContain(fixture.record.id);

    // A reconnect for the same tenant and case joins the same room and identity.
    const second = await postSession(app, body, "org-a");
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { room: string };
    expect(secondBody.room).toBe(firstBody.room);
    expect(livekitMock.tokens[1]?.identity).toBe(firstIdentity);
  });

  it("allows an unowned synthetic case in demo mode", async () => {
    const store = new MemoryCaseStore();
    const fixture = caseWithVoiceConsents();
    await store.upsert(fixture.record);
    const app = createApp({ demoMode: true, livekit: LIVEKIT, voiceEnabled: true }, { store });

    const response = await postSession(
      app,
      sessionBody(fixture.record.id, fixture.cloudConsentId, fixture.microphoneConsentId),
      undefined,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(
      expect.objectContaining({ token: "synthetic-livekit-token", model: "local-scripted" }),
    );
    expect(livekitMock.toJwt).toHaveBeenCalledTimes(1);
  });
});
