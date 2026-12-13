import { describe, expect, it } from "vitest";
import {
  ApproveRequestSchema,
  AsrRequestSchema,
  AsrResponseSchema,
  CaseListQuerySchema,
  CaseListResponseSchema,
  ErrorBodySchema,
  ErrorCodeSchema,
  ExtractRequestSchema,
  ExtractResponseSchema,
  HealthResponseSchema,
  LidRequestSchema,
  LidResponseSchema,
  OcrRequestSchema,
  OcrResponseSchema,
  ProvenanceSchema,
  TranslateRequestSchema,
  TranslateResponseSchema,
  TtsRequestSchema,
  TtsResponseSchema,
} from "../src/index.js";

// Every value is synthetic. No real patient data is used.
const CONSENT_ID = "3f2b8c1e-6a4d-4e2b-9c7f-1a2b3c4d5e6f";
const CASE_ID = "7d4e9a2b-1c3f-4b5a-8e6d-9f0a1b2c3d4e";
const ANSWER_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const FACT_ID = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
const AUDIO_BASE64 = "U1lOVEhFVElD";
const TIMESTAMP = "2026-11-18T10:00:00.000Z";

const provenance = {
  provider: "demo-fixture",
  model: "fixture-v1",
  language: "hi",
  consentId: CONSENT_ID,
  timestamp: TIMESTAMP,
  retentionNote: "Synthetic demo data, not retained.",
};

const providerBase = { consentId: CONSENT_ID, languageTag: "hi", caseId: CASE_ID, fixtureId: "asr-hi-01" };

describe("route contracts accept synthetic valid examples", () => {
  const valid: readonly [string, { parse(value: unknown): unknown }, unknown][] = [
    ["ErrorBodySchema", ErrorBodySchema, { error: { code: "consent_required", message: "Consent needed." } }],
    ["HealthResponseSchema", HealthResponseSchema, { status: "ok", demoMode: true, providers: { configured: true } }],
    ["ProvenanceSchema", ProvenanceSchema, provenance],
    ["AsrRequestSchema", AsrRequestSchema, { ...providerBase, audioBase64: AUDIO_BASE64 }],
    ["LidRequestSchema", LidRequestSchema, { ...providerBase, audioBase64: AUDIO_BASE64 }],
    ["TranslateRequestSchema", TranslateRequestSchema, { ...providerBase, text: "one tablet", targetTag: "en" }],
    ["TtsRequestSchema", TtsRequestSchema, { ...providerBase, text: "Take one tablet." }],
    ["OcrRequestSchema", OcrRequestSchema, { ...providerBase, imageBase64: AUDIO_BASE64 }],
    ["ExtractRequestSchema", ExtractRequestSchema, { ...providerBase, transcript: "chest pain", answerId: ANSWER_ID }],
    ["AsrResponseSchema", AsrResponseSchema, { result: { transcript: "ek goli" }, provenance }],
    ["LidResponseSchema", LidResponseSchema, { result: { languageTag: "hi" }, provenance }],
    ["TranslateResponseSchema", TranslateResponseSchema, { result: { text: "one tablet" }, provenance }],
    ["TtsResponseSchema", TtsResponseSchema, { result: { audioBase64: AUDIO_BASE64 }, provenance }],
    ["OcrResponseSchema", OcrResponseSchema, { result: { candidates: ["Metf0rmin 500 mg"] }, provenance }],
    [
      "ExtractResponseSchema",
      ExtractResponseSchema,
      {
        result: {
          facts: [
            {
              id: FACT_ID,
              key: "dosing_time",
              value: "every morning",
              source: "caregiver",
              confirmed: false,
              language: "hi",
              originalText: "roz subah",
              draftLabel: "AI-drafted",
              reviewStatus: "drafted",
            },
          ],
          meta: { received: 1, dropped: 0 },
        },
        provenance,
      },
    ],
    ["CaseListQuerySchema", CaseListQuerySchema, { status: "needs_review", cursor: CASE_ID }],
    ["CaseListResponseSchema", CaseListResponseSchema, { items: [] }],
    ["ApproveRequestSchema", ApproveRequestSchema, { prescription: { medicineName: "Synthetic Medicine" } }],
  ];

  for (const [name, schema, example] of valid) {
    it(`${name} accepts its example`, () => {
      expect(schema.parse(example)).toEqual(example);
    });
  }
});

describe("route contracts reject an unknown key", () => {
  const withExtraKey: readonly [string, { safeParse(value: unknown): { success: boolean } }, unknown][] = [
    ["ErrorBodySchema", ErrorBodySchema, { error: { code: "not_found", message: "Missing.", extra: "x" } }],
    ["HealthResponseSchema", HealthResponseSchema, { status: "ok", demoMode: true, providers: { configured: true }, x: 1 }],
    ["ProvenanceSchema", ProvenanceSchema, { ...provenance, transcript: "SYNTHETIC" }],
    ["AsrRequestSchema", AsrRequestSchema, { ...providerBase, audioBase64: AUDIO_BASE64, token: "x" }],
    ["LidRequestSchema", LidRequestSchema, { ...providerBase, audioBase64: AUDIO_BASE64, token: "x" }],
    ["TranslateRequestSchema", TranslateRequestSchema, { ...providerBase, text: "a", targetTag: "en", x: 1 }],
    ["TtsRequestSchema", TtsRequestSchema, { ...providerBase, text: "a", x: 1 }],
    ["OcrRequestSchema", OcrRequestSchema, { ...providerBase, imageBase64: AUDIO_BASE64, x: 1 }],
    ["ExtractRequestSchema", ExtractRequestSchema, { ...providerBase, transcript: "a", x: 1 }],
    ["AsrResponseSchema", AsrResponseSchema, { result: { transcript: "a", extra: 1 }, provenance }],
    ["ExtractResponseSchema", ExtractResponseSchema, { result: { facts: [], meta: { received: 0, dropped: 0 } }, provenance, x: 1 }],
    ["CaseListQuerySchema", CaseListQuerySchema, { owner: "someone" }],
    ["CaseListResponseSchema", CaseListResponseSchema, { items: [], total: 1 }],
    ["ApproveRequestSchema", ApproveRequestSchema, { prescription: {}, clinicianId: "x" }],
  ];

  for (const [name, schema, example] of withExtraKey) {
    it(`${name} rejects an extra key`, () => {
      expect(schema.safeParse(example).success).toBe(false);
    });
  }
});

describe("request contract rules", () => {
  it("rejects base64 that is malformed or not padded to a multiple of four", () => {
    expect(AsrRequestSchema.safeParse({ ...providerBase, audioBase64: "not base64!" }).success).toBe(false);
    expect(AsrRequestSchema.safeParse({ ...providerBase, audioBase64: "U1lOVEhFV" }).success).toBe(false);
    expect(AsrRequestSchema.safeParse({ ...providerBase, audioBase64: "" }).success).toBe(false);
  });

  it("rejects a consent ID or case ID that is not a UUID v4", () => {
    expect(TtsRequestSchema.safeParse({ ...providerBase, consentId: "not-a-uuid", text: "a" }).success).toBe(false);
    expect(TtsRequestSchema.safeParse({ ...providerBase, caseId: "1234", text: "a" }).success).toBe(false);
  });

  it("rejects a fixture ID with characters outside the allowed set", () => {
    expect(TtsRequestSchema.safeParse({ ...providerBase, fixtureId: "../secret", text: "a" }).success).toBe(false);
  });

  it("accepts a TTS voice role of agent or kamala, rejects other strings, and allows it to be absent", () => {
    expect(TtsRequestSchema.safeParse({ ...providerBase, text: "a", voice: "agent" }).success).toBe(true);
    expect(TtsRequestSchema.safeParse({ ...providerBase, text: "a", voice: "kamala" }).success).toBe(true);
    expect(TtsRequestSchema.safeParse({ ...providerBase, text: "a" }).success).toBe(true);
    expect(TtsRequestSchema.safeParse({ ...providerBase, text: "a", voice: "patient" }).success).toBe(false);
    expect(TtsRequestSchema.safeParse({ ...providerBase, text: "a", voice: "bram" }).success).toBe(false);
  });

  it("rejects an extraction response fact whose key names a diagnosis", () => {
    const response = {
      result: {
        facts: [
          {
            id: FACT_ID,
            key: "diagnosis",
            value: "SYNTHETIC",
            source: "caregiver",
            confirmed: false,
            language: "hi",
            originalText: "SYNTHETIC",
            reviewStatus: "drafted",
          },
        ],
        meta: { received: 1, dropped: 0 },
      },
      provenance,
    };
    expect(ExtractResponseSchema.safeParse(response).success).toBe(false);
  });

  it("lists every error code the gateway can return", () => {
    expect(ErrorCodeSchema.options).toEqual(
      expect.arrayContaining([
        "invalid_request",
        "consent_required",
        "unsupported_language",
        "incomplete_approval",
        "provider_unconfigured",
        "internal_error",
      ]),
    );
    expect(ErrorCodeSchema.options).toHaveLength(15);
  });
});
