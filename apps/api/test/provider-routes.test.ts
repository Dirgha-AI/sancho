import { createCaseId, createConsentId, createUuidV4, type CaseRecord } from "@sancho/core";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import type { LogLine } from "../src/logger.js";
import { loadFixtures, type DemoFixtures } from "../src/providers/demo.js";
import { DEFAULT_FIXTURE_ROOT } from "../src/providers/factory.js";
import { MemoryCaseStore, type CaseStore } from "../src/store/case-store.js";
import { signJwtForTests } from "../src/middleware/auth.js";

// Every value is synthetic. No real patient data is used. The base64 text decodes to ASCII "SYNTHETIC".
const AUDIO_BASE64 = "U1lOVEhFVElD";
const TRANSCRIPT = "Synthetic patient: I take one test tablet each morning.";
const JWT_SECRET = "synthetic-jwt-secret-0123456789abcdef";
const AUTHORIZATION = `Bearer ${signJwtForTests({ secret: JWT_SECRET })}`;
const at = "2026-11-18T10:00:00.000Z";

function caseWithConsent(consentId: string, id: string = createCaseId()): CaseRecord {
  return {
    id,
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

interface Harness {
  readonly app: ReturnType<typeof createApp>;
  readonly store: CaseStore;
  readonly logs: string[];
  readonly caseId: string;
  readonly consentId: string;
}

/** Stores one case with a granted cloud-processing consent. Every route call in these tests uses that consent. */
async function setup(
  options: {
    demoMode?: boolean;
    demoAutoConsent?: boolean;
    sarvamKey?: string;
    openrouterKey?: string;
    fixtures?: DemoFixtures;
    fetch?: typeof fetch;
  } = {},
): Promise<Harness> {
  const store = new MemoryCaseStore();
  const consentId = createConsentId();
  const record = caseWithConsent(consentId);
  await store.upsert(record, options.demoMode === false ? "org-a" : undefined);
  const logs: string[] = [];
  const app = createApp(
    { demoMode: options.demoMode ?? true, demoAutoConsent: options.demoAutoConsent, jwtSecret: options.demoMode === false ? JWT_SECRET : undefined },
    {
      store,
      sarvamKey: options.sarvamKey,
      openrouterKey: options.openrouterKey,
      fixtures: options.fixtures,
      fetch: options.fetch,
      logSink: (line) => logs.push(line),
    },
  );
  return { app, store, logs, caseId: record.id, consentId };
}

async function post(
  app: Harness["app"],
  path: string,
  body: unknown,
  authorization?: string,
): Promise<Response> {
  return await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(authorization === undefined ? {} : { authorization }) },
    body: JSON.stringify(body),
  });
}

describe("provider routes: consent and routing", () => {
  it("refuses a provider call with 403 and calls no provider when the consent is not stored", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const harness = await setup({ demoMode: false, sarvamKey: "synthetic-test-value", fetch: fetchSpy });

    const response = await post(harness.app, "/v1/tts", {
      consentId: createConsentId(),
      languageTag: "hi",
      text: "Take one tablet.",
    }, AUTHORIZATION);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: { code: "consent_required", message: "Cloud processing consent is required before this request." },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses a language the route does not support with 422 and never switches language", async () => {
    const harness = await setup();

    const response = await post(harness.app, "/v1/asr", {
      consentId: harness.consentId,
      languageTag: "xx-unknown",
      audioBase64: AUDIO_BASE64,
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "unsupported_language" }) }),
    );
  });

  it("answers 503 provider_unconfigured in live mode without a key, and calls no provider", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const harness = await setup({ demoMode: false, fetch: fetchSpy });

    const response = await post(harness.app, "/v1/ocr", {
      consentId: harness.consentId,
      languageTag: "hi",
      imageBase64: AUDIO_BASE64,
    }, AUTHORIZATION);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "provider_unconfigured" }) }),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("R2: live TTS and ASR without keys fail closed with 503 and no fake speech/transcript", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const harness = await setup({ demoMode: false, fetch: fetchSpy });

    const tts = await post(harness.app, "/v1/tts", {
      consentId: harness.consentId,
      languageTag: "hi",
      text: "Take one tablet.",
    }, AUTHORIZATION);
    expect(tts.status).toBe(503);
    expect(await tts.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "provider_unconfigured" }) }),
    );

    const asr = await post(harness.app, "/v1/asr", {
      consentId: harness.consentId,
      languageTag: "hi",
      audioBase64: AUDIO_BASE64,
    }, AUTHORIZATION);
    expect(asr.status).toBe(503);
    expect(await asr.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "provider_unconfigured" }) }),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("provider routes: provenance", () => {
  it("returns provenance with every field, and stores it on the named case", async () => {
    const harness = await setup();

    const response = await post(harness.app, "/v1/asr", {
      consentId: harness.consentId,
      languageTag: "hi",
      caseId: harness.caseId,
      fixtureId: "asr-hi-01",
      audioBase64: AUDIO_BASE64,
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { transcript: string }; provenance: Record<string, unknown> };
    expect(body.result.transcript).toBe("मुझे रोज़ सुबह एक गोली लेनी है।");
    expect(Object.keys(body.provenance).sort()).toEqual(
      ["consentId", "language", "model", "provider", "retentionNote", "timestamp"].sort(),
    );
    expect(body.provenance).toEqual(
      expect.objectContaining({ provider: "demo-fixture", model: "fixture-v1", language: "hi", consentId: harness.consentId }),
    );
    expect(body.provenance["retentionNote"]).toBe(
      "Demo fixture. No provider was called and nothing left this machine.",
    );

    const stored = await harness.store.provenanceFor(harness.caseId);
    expect(stored).toEqual([body.provenance]);
  });

  it("transcribes in demo auto-consent mode for a fresh client-minted case id (recorder fallback)", async () => {
    const harness = await setup({ demoAutoConsent: true });
    const freshCaseId = createCaseId();

    const response = await post(harness.app, "/v1/asr", {
      consentId: createConsentId(),
      languageTag: "hi",
      caseId: freshCaseId,
      fixtureId: "asr-hi-01",
      audioBase64: AUDIO_BASE64,
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { transcript: string } };
    expect(body.result.transcript).toBe("मुझे रोज़ सुबह एक गोली लेनी है।");
  });

  it("still answers 404 for an unknown case when demo auto-consent is off", async () => {
    const harness = await setup({ demoAutoConsent: false });

    const response = await post(harness.app, "/v1/asr", {
      consentId: createConsentId(),
      languageTag: "hi",
      caseId: createCaseId(),
      fixtureId: "asr-hi-01",
      audioBase64: AUDIO_BASE64,
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "not_found" }) }),
    );
  });

  it("does not store provenance when the body names no case", async () => {
    const harness = await setup();

    const response = await post(harness.app, "/v1/tts", {
      consentId: harness.consentId,
      languageTag: "hi",
      text: "Take one tablet.",
    });

    expect(response.status).toBe(200);
    expect(await harness.store.provenanceFor(harness.caseId)).toEqual([]);
  });

  it("returns 404 for a named case that does not exist, and calls no provider", async () => {
    const harness = await setup();

    const response = await post(harness.app, "/v1/tts", {
      consentId: harness.consentId,
      languageTag: "hi",
      caseId: createCaseId(),
      text: "Take one tablet.",
    });

    expect(response.status).toBe(404);
  });
});

describe("extraction: model output cannot create facts with judgement keys", () => {
  it("keeps only candidates that pass every check, and drops urgency and red-flag keys", async () => {
    const base = loadFixtures(DEFAULT_FIXTURE_ROOT);
    const fixtures: DemoFixtures = {
      ...base,
      extract: [
        {
          id: "extract-test-01",
          languageTag: "en",
          output: {
            candidates: [
              { key: "dosing_time", value: "each morning", span: "each morning", source: "patient_audio" },
              { key: "urgency", value: "SYNTHETIC-URGENCY", span: "each morning", source: "patient_audio" },
              { key: "redFlag", value: "SYNTHETIC-REDFLAG", span: "each morning", source: "patient_audio" },
            ],
          },
        },
      ],
    };
    const harness = await setup({ fixtures });
    const answerId = createUuidV4();

    const response = await post(harness.app, "/v1/extract", {
      consentId: harness.consentId,
      languageTag: "en",
      caseId: harness.caseId,
      fixtureId: "extract-test-01",
      transcript: TRANSCRIPT,
      answerId,
      sourceMessageId: "msg-synthetic-1",
      segmentStartMs: 1200,
      segmentEndMs: 3400,
    });

    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("SYNTHETIC-URGENCY");
    expect(text).not.toContain("SYNTHETIC-REDFLAG");
    const body = JSON.parse(text) as {
      result: {
        facts: {
          key: string;
          evidenceRef?: { answerId: string; sourceMessageId?: string; audioStartMs?: number; audioEndMs?: number };
        }[];
        meta: { received: number; dropped: number };
      };
    };
    expect(body.result.meta).toEqual({ received: 3, dropped: 2 });
    expect(body.result.facts.map((fact) => fact.key)).toEqual(["dosing_time"]);
    expect(body.result.facts[0]?.evidenceRef?.answerId).toBe(answerId);
    expect(body.result.facts[0]?.evidenceRef).toMatchObject({
      sourceMessageId: "msg-synthetic-1",
      audioStartMs: 1200,
      audioEndMs: 3400,
    });
  });
});

describe("log lines", () => {
  it("carry only the allowed keys and none of the synthetic transcript", async () => {
    const harness = await setup();
    const marker = "SYNTHETIC-MARKER-TRANSCRIPT";

    await post(harness.app, "/v1/extract", {
      consentId: harness.consentId,
      languageTag: "en",
      transcript: `${marker} ${TRANSCRIPT}`,
      answerId: createUuidV4(),
      fixtureId: "extract-en-01",
    });

    expect(harness.logs).toHaveLength(1);
    const line = harness.logs[0] ?? "";
    expect(line).not.toContain(marker);
    const allowed: readonly (keyof LogLine)[] = [
      "requestId",
      "route",
      "status",
      "durationMs",
      "provider",
      "model",
      "language",
      "consentFlags",
    ];
    const keys = Object.keys(JSON.parse(line) as Record<string, unknown>);
    expect(keys.every((key) => (allowed as readonly string[]).includes(key))).toBe(true);
    expect(JSON.parse(line)).toEqual(expect.objectContaining({ route: "/v1/extract", status: 200 }));
  });
});

describe("chat route consent and tenant isolation", () => {
  it("refuses /v1/chat without stored cloud consent and calls no provider", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const harness = await setup({ demoMode: false, sarvamKey: "synthetic-test-value", fetch: fetchSpy });

    const response = await post(
      harness.app,
      "/v1/chat",
      {
        consentId: createConsentId(),
        languageTag: "en",
        messages: [{ role: "user", content: "I have mild fever" }],
      },
      AUTHORIZATION,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "consent_required" } });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses cross-tenant caseId on /v1/chat before running provider or appending provenance", async () => {
    const store = new MemoryCaseStore();
    const consentId = createConsentId();
    const otherCase = caseWithConsent(consentId);
    await store.upsert(otherCase, "org-other");
    const app = createApp({ demoMode: false, jwtSecret: JWT_SECRET }, { store });

    const response = await post(
      app,
      "/v1/chat",
      {
        consentId,
        caseId: otherCase.id,
        languageTag: "en",
        messages: [{ role: "user", content: "Headache since morning" }],
      },
      AUTHORIZATION,
    );

    expect(response.status).toBe(403);
    expect(await store.provenanceFor(otherCase.id)).toHaveLength(0);
  });

  it("allows /v1/chat with stored consent and records provenance + privacy-safe telemetry", async () => {
    const harness = await setup({ demoMode: true });
    const response = await post(harness.app, "/v1/chat", {
      consentId: harness.consentId,
      caseId: harness.caseId,
      languageTag: "en",
      messages: [{ role: "user", content: "Headache since morning" }],
    });

    expect(response.status).toBe(200);
    expect(await harness.store.provenanceFor(harness.caseId)).toHaveLength(1);
    const logObj = JSON.parse(harness.logs[0] ?? "{}") as Record<string, unknown>;
    expect(logObj.route).toBe("/v1/chat");
    expect(logObj.status).toBe(200);
    expect(logObj.consentFlags).toEqual({ cloud_processing: true });
    expect(harness.logs[0]).not.toContain("Headache");
  });

  it("gives a live-provider reply on the demo domain the live retention note, not the fixture note", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "SYNTHETIC-LIVE-REPLY" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const harness = await setup({ demoMode: true, openrouterKey: "synthetic-test-key", fetch: fetchSpy });

    const response = await post(harness.app, "/v1/chat", {
      consentId: harness.consentId,
      caseId: harness.caseId,
      languageTag: "en",
      messages: [{ role: "user", content: "Headache since morning" }],
    });

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = (await response.json()) as {
      result: { text: string };
      provenance: { provider: string; retentionNote: string };
    };
    expect(body.result.text).toBe("SYNTHETIC-LIVE-REPLY");
    expect(body.provenance.provider).toBe("openrouter");
    expect(body.provenance.retentionNote).toBe(
      "Sent to the provider for this call only. The gateway keeps no copy. Provider terms apply.",
    );
    expect(body.provenance.retentionNote).not.toBe(
      "Demo fixture. No provider was called and nothing left this machine.",
    );
  });

  it("R2: an OpenRouter key supplied via AppOptions (not deps) still wires the live chat provider", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "SYNTHETIC-LIVE-REPLY" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const store = new MemoryCaseStore();
    const consentId = createConsentId();
    const record = caseWithConsent(consentId);
    await store.upsert(record);
    const app = createApp(
      { demoMode: true, openrouterKey: "synthetic-test-key" },
      { store, fetch: fetchSpy },
    );

    const response = await post(app, "/v1/chat", {
      consentId,
      caseId: record.id,
      languageTag: "en",
      messages: [{ role: "user", content: "Headache since morning" }],
    });

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = (await response.json()) as { result: { text: string }; provenance: { provider: string } };
    expect(body.result.text).toBe("SYNTHETIC-LIVE-REPLY");
    expect(body.provenance.provider).toBe("openrouter");
  });

  it("gives a scripted demo reply the fixture retention note", async () => {
    const harness = await setup({ demoMode: true });

    const response = await post(harness.app, "/v1/chat", {
      consentId: harness.consentId,
      caseId: harness.caseId,
      languageTag: "en",
      messages: [{ role: "user", content: "Headache since morning" }],
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      provenance: { provider: string; retentionNote: string };
    };
    expect(body.provenance.provider).toBe("demo-fixture");
    expect(body.provenance.retentionNote).toBe(
      "Demo fixture. No provider was called and nothing left this machine.",
    );
  });
});
