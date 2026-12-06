import { createCaseId, createConsentId, createUuidV4, type CaseRecord } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import {
  GEMINI_DEFAULTS,
  createGeminiChatProvider,
  createGeminiExtractProvider,
  createGeminiOcrProvider,
  createGeminiProviderSet,
} from "../src/providers/gemini.js";
import { createProviders } from "../src/providers/factory.js";
import { ProviderHttpError } from "../src/providers/timeout.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value is synthetic. No real network call is made: fetch is always a mock.
const GEMINI_KEY = "synthetic-gemini-key-0123456789";
const JWT_SECRET = "synthetic-jwt-secret-0123456789abcdef";
const consentId = createConsentId();
const at = "2026-11-18T10:00:00.000Z";

function signal(): AbortSignal {
  return new AbortController().signal;
}

interface SeenCall {
  readonly url: string;
  readonly init: RequestInit;
  readonly body: Record<string, unknown>;
}

function geminiResponse(text: string): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function capturingFetch(textFor: (body: Record<string, unknown>) => string): {
  fetch: typeof fetch;
  seen: SeenCall[];
} {
  const seen: SeenCall[] = [];
  const fetch: typeof globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    seen.push({ url: String(url), init: init ?? {}, body });
    return geminiResponse(textFor(body));
  }) as typeof fetch;
  return { fetch, seen };
}

describe("Gemini defaults", () => {
  it("points at the Generative Language v1beta API with gemini-2.5-flash", () => {
    expect(GEMINI_DEFAULTS).toEqual({
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash",
    });
  });
});

describe("createGeminiExtractProvider", () => {
  it("posts the transcript, sends the key only in the header, and keeps valid candidates", async () => {
    const transcript = "Synthetic patient: I take one test tablet each morning.";
    const modelText = [
      "```json",
      JSON.stringify([
        { key: "dosing_time", value: "each morning", span: "each morning", source: "patient_text" },
        { key: "diagnosis", value: "should be dropped", span: "each morning", source: "patient_text" },
        { key: "incomplete", value: 42, span: "each morning", source: "patient_text" },
        "not-an-object",
      ]),
      "```",
    ].join("\n");
    const { fetch, seen } = capturingFetch(() => modelText);
    const provider = createGeminiExtractProvider({ apiKey: GEMINI_KEY, fetch });

    const reply = await provider.extract({ languageTag: "en", consentId, signal: signal(), transcript });

    expect(reply).toEqual({
      provider: "gemini",
      model: "gemini-2.5-flash",
      candidates: [
        { key: "dosing_time", value: "each morning", span: "each morning", source: "patient_text" },
      ],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
    );
    expect(seen[0]?.url).not.toContain(GEMINI_KEY);
    const headers = new Headers(seen[0]?.init.headers);
    expect(headers.get("x-goog-api-key")).toBe(GEMINI_KEY);
    expect(JSON.stringify(seen[0]?.body)).not.toContain(GEMINI_KEY);
    const sent = JSON.stringify(seen[0]?.body);
    expect(sent).toContain(transcript);
    for (const banned of ["diagnosis", "assessment", "plan", "triage", "urgency"]) {
      expect(sent).toContain(banned);
    }
  });

  it("honours a custom model and baseUrl without leaving the key in the URL", async () => {
    const { fetch, seen } = capturingFetch(() => "[]");
    const provider = createGeminiExtractProvider({
      apiKey: GEMINI_KEY,
      fetch,
      baseUrl: "https://example.test/v1beta/",
      model: "gemini-test-pro",
    });

    const reply = await provider.extract({
      languageTag: "en",
      consentId,
      signal: signal(),
      transcript: "Synthetic transcript.",
    });

    expect(reply.model).toBe("gemini-test-pro");
    expect(seen[0]?.url).toBe("https://example.test/v1beta/models/gemini-test-pro:generateContent");
    expect(seen[0]?.url).not.toContain(GEMINI_KEY);
  });

  it("throws ProviderHttpError(502) on a malformed non-JSON model body", async () => {
    const provider = createGeminiExtractProvider({
      apiKey: GEMINI_KEY,
      fetch: (async () => geminiResponse("this is not json at all")) as typeof fetch,
    });

    await expect(
      provider.extract({ languageTag: "en", consentId, signal: signal(), transcript: "Synthetic." }),
    ).rejects.toBeInstanceOf(ProviderHttpError);
    await expect(
      provider.extract({ languageTag: "en", consentId, signal: signal(), transcript: "Synthetic." }),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("throws ProviderHttpError with the HTTP status on an HTTP failure", async () => {
    const provider = createGeminiExtractProvider({
      apiKey: GEMINI_KEY,
      fetch: (async () => new Response("", { status: 429 })) as typeof fetch,
    });

    await expect(
      provider.extract({ languageTag: "en", consentId, signal: signal(), transcript: "Synthetic." }),
    ).rejects.toMatchObject({ status: 429 });
  });
});

describe("createGeminiOcrProvider", () => {
  it("sends JPEG bytes as image/jpeg inlineData and returns plain candidate strings", async () => {
    const image = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const { fetch, seen } = capturingFetch(() =>
      JSON.stringify({ candidates: ["TestMed 500 mg", "Take each morning"] }),
    );
    const provider = createGeminiOcrProvider({ apiKey: GEMINI_KEY, fetch });

    const reply = await provider.read({ languageTag: "en", consentId, signal: signal(), image });

    expect(reply).toEqual({
      provider: "gemini",
      model: "gemini-2.5-flash",
      candidates: ["TestMed 500 mg", "Take each morning"],
    });
    const contents = seen[0]?.body.contents as Array<{ parts: Array<Record<string, unknown>> }>;
    const inline = contents[0]?.parts.find((part) => "inlineData" in part)?.inlineData as Record<
      string,
      unknown
    >;
    expect(inline).toEqual({
      mimeType: "image/jpeg",
      data: Buffer.from(image).toString("base64"),
    });
    expect(new Headers(seen[0]?.init.headers).get("x-goog-api-key")).toBe(GEMINI_KEY);
    expect(seen[0]?.url).not.toContain(GEMINI_KEY);
  });

  it("detects PNG bytes from the 0x89 0x50 header", async () => {
    const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]);
    const { fetch, seen } = capturingFetch(() => JSON.stringify({ candidates: ["TestMed 500 mg"] }));
    const provider = createGeminiOcrProvider({ apiKey: GEMINI_KEY, fetch });

    await provider.read({ languageTag: "en", consentId, signal: signal(), image });

    const contents = seen[0]?.body.contents as Array<{ parts: Array<Record<string, unknown>> }>;
    const inline = contents[0]?.parts.find((part) => "inlineData" in part)?.inlineData as Record<
      string,
      unknown
    >;
    expect(inline.mimeType).toBe("image/png");
    expect(inline.data).toBe(Buffer.from(image).toString("base64"));
  });
});

describe("createGeminiChatProvider", () => {
  it("maps system to systemInstruction and assistant to the model role", async () => {
    const seen: SeenCall[] = [];
    const fetch: typeof globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({
        url: String(url),
        init: init ?? {},
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return new Response(
        JSON.stringify({
          candidates: [{ content: { role: "model", parts: [{ text: "Hello " }, { text: "there" }] } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const provider = createGeminiChatProvider({ apiKey: GEMINI_KEY, fetch });

    const reply = await provider.chat({
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello" },
        { role: "user", content: "How are you?" },
      ],
      languageTag: "en",
      signal: signal(),
    });

    expect(reply).toEqual({ provider: "gemini", model: "gemini-2.5-flash", text: "Hello there" });
    const body = seen[0]?.body;
    expect(body?.systemInstruction).toEqual({ parts: [{ text: "Be brief." }] });
    const contents = body?.contents as Array<{ role: string }>;
    expect(contents.map((content) => content.role)).toEqual(["user", "model", "user"]);
    expect(new Headers(seen[0]?.init.headers).get("x-goog-api-key")).toBe(GEMINI_KEY);
    expect(seen[0]?.url).not.toContain(GEMINI_KEY);
  });
});

describe("createGeminiProviderSet", () => {
  it("returns undefined without a key and a full slice with one", () => {
    const fetch: typeof globalThis.fetch = (async () => geminiResponse("[]")) as typeof fetch;
    expect(createGeminiProviderSet({ apiKey: "", fetch })).toBeUndefined();
    expect(createGeminiProviderSet({ apiKey: "   ", fetch })).toBeUndefined();
    expect(createGeminiProviderSet({ fetch })).toBeUndefined();

    const set = createGeminiProviderSet({ apiKey: GEMINI_KEY, fetch });
    expect(set?.extract).toBeDefined();
    expect(set?.ocr).toBeDefined();
    expect(set?.chat).toBeDefined();
  });
});

describe("createProviders with Gemini", () => {
  it("is unconfigured in gemini mode without a key", () => {
    expect(createProviders({ demoMode: false, providerMode: "gemini", geminiKey: "  " })).toEqual({
      providers: undefined,
      configured: false,
      mode: "gemini",
      supportedRoutes: ["ocr", "extract"],
    });
  });

  it("configures extract, ocr, and chat in gemini mode with a key", () => {
    const result = createProviders({
      demoMode: false,
      providerMode: "gemini",
      geminiKey: GEMINI_KEY,
      fetch: (async () => geminiResponse("[]")) as typeof fetch,
    });
    expect(result.configured).toBe(true);
    expect(result.mode).toBe("gemini");
    expect(result.supportedRoutes).toEqual(["ocr", "extract"]);
    expect(result.providers?.extract).toBeDefined();
    expect(result.providers?.ocr).toBeDefined();
    expect(result.providers?.chat).toBeDefined();
  });

  it("keeps demo fixtures intact in demo mode even with a Gemini key", async () => {
    const fetch: typeof globalThis.fetch = (async () => geminiResponse("[]")) as typeof fetch;
    const result = createProviders({ demoMode: true, geminiKey: GEMINI_KEY, fetch });

    const reply = await result.providers?.extract?.extract({
      languageTag: "en",
      consentId,
      signal: signal(),
      transcript: "Synthetic patient: I take one test tablet each morning.",
    });

    expect(reply?.provider).toBe("demo-fixture");
  });

  it("merges Gemini extract/ocr into live sarvam and whisper modes when a key is present", () => {
    const fetch: typeof globalThis.fetch = (async () => geminiResponse("[]")) as typeof fetch;
    const sarvam = createProviders({
      demoMode: false,
      providerMode: "sarvam",
      sarvamKey: "synthetic-sarvam-key-0123456789",
      geminiKey: GEMINI_KEY,
      fetch,
    });
    expect(sarvam.providers?.extract).toBeDefined();
    expect(sarvam.providers?.chat).toBeDefined();

    const whisper = createProviders({
      demoMode: false,
      providerMode: "whisper",
      whisperApiKey: "synthetic-whisper-key-0123456789",
      whisperApiUrl: "https://asr.example.test/v1/audio/transcriptions",
      geminiKey: GEMINI_KEY,
      fetch,
    });
    expect(whisper.providers?.asr).toBeDefined();
    expect(whisper.providers?.extract).toBeDefined();
    expect(whisper.providers?.ocr).toBeDefined();
  });
});

function caseWithConsent(id: string): CaseRecord {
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

describe("createApp in live gemini mode (mock fetch)", () => {
  it("serves /v1/extract and /v1/ocr through Gemini with gemini provenance", async () => {
    const transcript = "Synthetic patient: I take one test tablet each morning.";
    const { fetch, seen } = capturingFetch((body) =>
      JSON.stringify(body).includes("inlineData")
        ? JSON.stringify({ candidates: ["TestMed 500 mg", "Take each morning"] })
        : JSON.stringify([
            { key: "dosing_time", value: "each morning", span: "each morning", source: "patient_text" },
          ]),
    );
    const store = new MemoryCaseStore();
    await store.upsert(caseWithConsent(createCaseId()), "org-a");
    const app = createApp(
      { demoMode: false, jwtSecret: JWT_SECRET, providerMode: "gemini" },
      { store, geminiKey: GEMINI_KEY, fetch },
    );
    const authorization = `Bearer ${signJwtForTests({ secret: JWT_SECRET })}`;
    const post = async (path: string, body: unknown): Promise<Response> =>
      await app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json", authorization },
        body: JSON.stringify(body),
      });

    const extractResponse = await post("/v1/extract", {
      consentId,
      languageTag: "en",
      transcript,
      answerId: createUuidV4(),
    });
    expect(extractResponse.status).toBe(200);
    const extractText = await extractResponse.text();
    expect(extractText).not.toContain(GEMINI_KEY);
    const extractBody = JSON.parse(extractText) as {
      result: { facts: Array<{ key: string }>; meta: { received: number; dropped: number } };
      provenance: { provider: string; model: string };
    };
    expect(extractBody.result.facts.map((fact) => fact.key)).toEqual(["dosing_time"]);
    expect(extractBody.result.meta).toEqual({ received: 1, dropped: 0 });
    expect(extractBody.provenance).toMatchObject({ provider: "gemini", model: "gemini-2.5-flash" });

    const imageBase64 = Buffer.from(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])).toString("base64");
    const ocrResponse = await post("/v1/ocr", { consentId, languageTag: "en", imageBase64 });
    expect(ocrResponse.status).toBe(200);
    const ocrBody = (await ocrResponse.json()) as {
      result: { candidates: string[] };
      provenance: { provider: string; model: string };
    };
    expect(ocrBody.result.candidates).toEqual(["TestMed 500 mg", "Take each morning"]);
    expect(ocrBody.provenance).toMatchObject({ provider: "gemini", model: "gemini-2.5-flash" });

    expect(seen).toHaveLength(2);
    for (const call of seen) {
      expect(new Headers(call.init.headers).get("x-goog-api-key")).toBe(GEMINI_KEY);
      expect(call.url).not.toContain(GEMINI_KEY);
      expect(call.url).toContain(":generateContent");
    }
  });
});
