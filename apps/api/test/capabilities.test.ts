import { CapabilitiesResponseSchema, createCaseId, createConsentId, type CaseRecord } from "@sancho/core";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const WHISPER_KEY = "synthetic-whisper-key-0123456789";
const WHISPER_URL = "https://asr.example.test/v1/audio/transcriptions";
const AT = "2026-11-18T10:00:00.000Z";
const AUDIO_BASE64 = "U1lOVEhFVElD";

function caseWithConsent(consentId: string): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: AT,
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [{ id: consentId, kind: "cloud_processing", granted: true, recordedAtISO: AT, language: "en" }],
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

describe("GET /v1/capabilities", () => {
  it("reports demo mode and registry languages without a tenant token", async () => {
    const response = await createApp({ demoMode: true }).request("/v1/capabilities");
    const body = CapabilitiesResponseSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.providerMode).toBe("demo");
    expect(body.configured).toBe(true);
    expect(body.supportedLanguages.map((language) => language.bcp47)).toEqual(
      expect.arrayContaining(["en", "hi", "hi-Latn", "ta", "ar"]),
    );
  });

  it("reports Whisper ASR capabilities without exposing its key or endpoint", async () => {
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET, providerMode: "whisper" },
      { whisperApiKey: WHISPER_KEY, whisperApiUrl: WHISPER_URL },
    );
    const response = await app.request("/v1/capabilities");
    const text = await response.text();
    const body = CapabilitiesResponseSchema.parse(JSON.parse(text));

    expect(body).toMatchObject({ providerMode: "whisper", configured: true });
    expect(body.supportedLanguages.every((language) => language.capabilities.length === 1)).toBe(true);
    expect(body.supportedLanguages.every((language) => language.capabilities[0] === "asr")).toBe(true);
    expect(text).not.toContain(WHISPER_KEY);
    expect(text).not.toContain(WHISPER_URL);
  });

  it("reports an unconfigured Whisper mode without calling a provider", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET, providerMode: "whisper" },
      { fetch: fetchSpy },
    );
    const response = await app.request("/v1/capabilities");

    expect(await response.json()).toMatchObject({ providerMode: "whisper", configured: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("Whisper provider route", () => {
  it("uses the mocked HTTP ASR adapter and refuses unsupported provider routes", async () => {
    const store = new MemoryCaseStore();
    const consentId = createConsentId();
    await store.upsert(caseWithConsent(consentId), "org-a");
    const fetchSpy = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ transcript: "Synthetic Whisper transcript" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET, providerMode: "whisper" },
      { store, whisperApiKey: WHISPER_KEY, whisperApiUrl: WHISPER_URL, fetch: fetchSpy },
    );
    const authorization = `Bearer ${signJwtForTests({ secret: SECRET })}`;
    const headers = { "content-type": "application/json", authorization };

    const response = await app.request("/v1/asr", {
      method: "POST",
      headers,
      body: JSON.stringify({ consentId, languageTag: "hi", audioBase64: AUDIO_BASE64 }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      result: { transcript: "Synthetic Whisper transcript" },
      provenance: { provider: "whisper", model: "whisper-1" },
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const unsupported = await app.request("/v1/tts", {
      method: "POST",
      headers,
      body: JSON.stringify({ consentId, languageTag: "hi", text: "Synthetic reminder" }),
    });
    expect(unsupported.status).toBe(503);
    expect(await unsupported.json()).toMatchObject({ error: { code: "provider_unconfigured" } });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("rejects another tenant's consent before the provider call", async () => {
    const store = new MemoryCaseStore();
    const consentId = createConsentId();
    await store.upsert(caseWithConsent(consentId), "org-a");
    const fetchSpy = vi.fn<typeof fetch>();
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET, providerMode: "whisper" },
      { store, whisperApiKey: WHISPER_KEY, whisperApiUrl: WHISPER_URL, fetch: fetchSpy },
    );
    const response = await app.request("/v1/asr", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId: "org-b" })}`,
      },
      body: JSON.stringify({ consentId, languageTag: "hi", audioBase64: AUDIO_BASE64 }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "consent_required" } });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
