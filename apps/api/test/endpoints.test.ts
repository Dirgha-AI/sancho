import { createCaseId, createConsentId, createUuidV4, ErrorBodySchema, type CaseRecord } from "@sancho/core";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { LIMITS } from "../src/middleware/body-limit.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { signJwtForTests } from "../src/middleware/auth.js";

// Every value is synthetic. No real patient data is used. The base64 text decodes to ASCII "SYNTHETIC".
const AUDIO_BASE64 = "U1lOVEhFVElD";
const MARKER = "SYNTHETIC-MARKER-VALUE";
const at = "2026-11-18T10:00:00.000Z";

interface Endpoint {
  readonly path: string;
  /** The body for a valid demo call. The fixture ID makes the answer explicit. */
  readonly valid: (consentId: string) => Record<string, unknown>;
  /** The result key that every successful answer carries. */
  readonly resultKey: string;
  /** The HTTP body limit for this route. */
  readonly limit: number;
}

const endpoints: readonly Endpoint[] = [
  {
    path: "/v1/asr",
    valid: (consentId) => ({ consentId, languageTag: "hi", fixtureId: "asr-hi-01", audioBase64: AUDIO_BASE64 }),
    resultKey: "transcript",
    limit: LIMITS.audioBytes,
  },
  {
    path: "/v1/lid",
    valid: (consentId) => ({ consentId, languageTag: "hi", fixtureId: "lid-hi-01", audioBase64: AUDIO_BASE64 }),
    resultKey: "languageTag",
    limit: LIMITS.audioBytes,
  },
  {
    path: "/v1/translate",
    valid: (consentId) => ({
      consentId,
      languageTag: "hi",
      fixtureId: "translate-hi-01",
      text: "मुझे रोज़ सुबह एक गोली लेनी है।",
      targetTag: "en",
    }),
    resultKey: "text",
    limit: LIMITS.jsonBytes,
  },
  {
    path: "/v1/tts",
    valid: (consentId) => ({ consentId, languageTag: "hi", text: "Take one tablet each morning." }),
    resultKey: "audioBase64",
    limit: LIMITS.jsonBytes,
  },
  {
    path: "/v1/ocr",
    valid: (consentId) => ({ consentId, languageTag: "en", fixtureId: "ocr-en-misread-01", imageBase64: AUDIO_BASE64 }),
    resultKey: "candidates",
    limit: LIMITS.imageBytes,
  },
  {
    path: "/v1/extract",
    valid: (consentId) => ({
      consentId,
      languageTag: "en",
      fixtureId: "extract-en-01",
      transcript: "Synthetic patient: I take one test tablet each morning.",
      answerId: createUuidV4(),
    }),
    resultKey: "facts",
    limit: LIMITS.jsonBytes,
  },
];

function caseWithConsent(consentId: string): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: at,
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [{ id: consentId, kind: "cloud_processing", granted: true, recordedAtISO: at, language: "en" }],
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

/** A demo app with one stored case. Its consent is the only one any call here may use. */
async function demoApp(): Promise<{ app: ReturnType<typeof createApp>; consentId: string }> {
  const store = new MemoryCaseStore();
  const consentId = createConsentId();
  await store.upsert(caseWithConsent(consentId));
  return { app: createApp({ demoMode: true }, { store }), consentId };
}

async function post(
  app: ReturnType<typeof createApp>,
  path: string,
  body: string,
  authorization?: string,
): Promise<Response> {
  return await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(authorization === undefined ? {} : { authorization }) },
    body,
  });
}

describe("provider endpoints in demo mode", () => {
  for (const endpoint of endpoints) {
    describe(endpoint.path, () => {
      it("answers a valid call with 200, the result, and provenance, and makes no network call", async () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch");
        const { app, consentId } = await demoApp();

        const response = await post(app, endpoint.path, JSON.stringify(endpoint.valid(consentId)));

        expect(response.status).toBe(200);
        const body = (await response.json()) as { result: Record<string, unknown>; provenance: { provider: string } };
        expect(Object.keys(body.result)).toContain(endpoint.resultKey);
        expect(body.provenance.provider).toBe("demo-fixture");
        expect(fetchSpy).not.toHaveBeenCalled();
        fetchSpy.mockRestore();
      });

      it("refuses a body with a field that is not a UUID with 400 and schema paths only", async () => {
        const { app, consentId } = await demoApp();
        const body = { ...endpoint.valid(consentId), consentId: MARKER };

        const response = await post(app, endpoint.path, JSON.stringify(body));

        expect(response.status).toBe(400);
        const text = await response.text();
        expect(ErrorBodySchema.parse(JSON.parse(text))).toEqual({
          error: expect.objectContaining({ code: "invalid_request", fields: ["consentId"] }),
        });
        expect(text).not.toContain(MARKER);
      });

      it("refuses a consent ID that is not stored with 403 consent_required", async () => {
        const { app } = await demoApp();

        const response = await post(app, endpoint.path, JSON.stringify(endpoint.valid(createConsentId())));

        expect(response.status).toBe(403);
        expect(ErrorBodySchema.parse(await response.json())).toEqual({
          error: expect.objectContaining({ code: "consent_required" }),
        });
      });

      it("refuses an unsupported language with 422 and no fallback language", async () => {
        const { app, consentId } = await demoApp();
        const body = { ...endpoint.valid(consentId), languageTag: "xx-unknown" };

        const response = await post(app, endpoint.path, JSON.stringify(body));

        expect(response.status).toBe(422);
        expect(ErrorBodySchema.parse(await response.json())).toEqual({
          error: expect.objectContaining({ code: "unsupported_language" }),
        });
      });

      it("refuses a body one byte over the route limit with 413 before any parsing", async () => {
        const { app } = await demoApp();

        const response = await post(app, endpoint.path, "a".repeat(endpoint.limit + 1));

        expect(response.status).toBe(413);
        expect(ErrorBodySchema.parse(await response.json())).toEqual({
          error: expect.objectContaining({ code: "payload_too_large" }),
        });
      });
    });
  }

  it("refuses a fixture ID that does not exist with 400 and the field name only", async () => {
    const { app, consentId } = await demoApp();
    const body = { ...endpoints[0]?.valid(consentId), fixtureId: "no-such-fixture" };

    const response = await post(app, "/v1/asr", JSON.stringify(body));

    expect(response.status).toBe(400);
    expect(ErrorBodySchema.parse(await response.json())).toEqual({
      error: expect.objectContaining({ code: "invalid_request", fields: ["fixtureId"] }),
    });
  });

  it("answers the 61st provider call in a minute with 429 rate_limited", async () => {
    const { app, consentId } = await demoApp();
    const body = JSON.stringify({ consentId, languageTag: "hi", text: "Take one tablet each morning." });

    for (let index = 0; index < 60; index += 1) {
      expect((await post(app, "/v1/tts", body)).status).toBe(200);
    }
    const refused = await post(app, "/v1/tts", body);

    expect(refused.status).toBe(429);
    expect(ErrorBodySchema.parse(await refused.json())).toEqual({
      error: expect.objectContaining({ code: "rate_limited" }),
    });
  });

  it("answers 503 provider_unconfigured in live mode without a key", async () => {
    const store = new MemoryCaseStore();
    const consentId = createConsentId();
    await store.upsert(caseWithConsent(consentId), "org-a");
    const secret = "synthetic-jwt-secret-0123456789abcdef";
    const app = createApp({ demoMode: false, jwtSecret: secret }, { store });

    const response = await post(
      app,
      "/v1/tts",
      JSON.stringify({ consentId, languageTag: "hi", text: "Take one tablet." }),
      `Bearer ${signJwtForTests({ secret })}`,
    );

    expect(response.status).toBe(503);
    expect(ErrorBodySchema.parse(await response.json())).toEqual({
      error: expect.objectContaining({ code: "provider_unconfigured" }),
    });
  });
});
