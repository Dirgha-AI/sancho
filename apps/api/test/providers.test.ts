import { bundledRegistry, createConsentId } from "@sancho/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/errors.js";
import { createProviders, DEFAULT_FIXTURE_ROOT } from "../src/providers/factory.js";
import { createDemoProviders, createDemoChatProvider, loadFixtures, pickFixture } from "../src/providers/demo.js";
import { selectLanguage, supportsRoute } from "../src/providers/router.js";
import { createSarvamProviders } from "../src/providers/sarvam.js";
import { createSmallestTtsProvider } from "../src/providers/smallest.js";
import { ProviderHttpError, mapProviderError, withTimeout } from "../src/providers/timeout.js";
import { createWhisperAsrProvider } from "../src/providers/whisper-http.js";

const consentId = createConsentId();

function signal(): AbortSignal {
  return new AbortController().signal;
}

function errorCode(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof ApiError ? error.code : "not-an-api-error";
  }
  return undefined;
}

describe("demo fixtures", () => {
  const fixtures = loadFixtures(DEFAULT_FIXTURE_ROOT);

  it("cover English, Hindi, Hinglish, Tamil and Arabic", () => {
    const languages = new Set(fixtures.asr.map((fixture) => fixture.languageTag));
    for (const tag of ["en", "hi", "hi-Latn", "ta", "ar"]) {
      expect(languages.has(tag)).toBe(true);
    }
  });

  it("include one red-flag phrase and one OCR misread", () => {
    const transcripts = fixtures.asr.map((fixture) => fixture.output.transcript);
    expect(transcripts.some((text) => text.includes("seene mein dard"))).toBe(true);

    const candidates = fixtures.ocr.flatMap((fixture) => fixture.output.candidates);
    expect(candidates).toContain("Metf0rmin 500 mg");
  });

  it("answers the same input with the same output and never calls fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const providers = createDemoProviders(fixtures);
    const audio = new Uint8Array([1, 2, 3, 4]);

    const first = await providers.asr.transcribe({ languageTag: "hi", consentId, signal: signal(), audio });
    const second = await providers.asr.transcribe({ languageTag: "hi", consentId, signal: signal(), audio });

    expect(second).toEqual(first);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("refuses a fixture ID that does not exist", () => {
    const list = fixtures.asr.filter((fixture) => fixture.languageTag === "en");
    expect(errorCode(() => pickFixture(list, { fixtureId: "no-such-fixture" }))).toBe("invalid_request");
  });

  it("returns the fixture named by fixtureId, even when the bytes differ", () => {
    const list = fixtures.asr.filter((fixture) => fixture.languageTag === "hi-Latn");
    const chosen = pickFixture(list, { fixtureId: "asr-hi-latn-01", bytes: new Uint8Array([9]) });
    expect(chosen.id).toBe("asr-hi-latn-01");
  });

  it("refuses an empty fixture list with unsupported_language", () => {
    expect(errorCode(() => pickFixture([], { text: "x" }))).toBe("unsupported_language");
  });

  it("demo chat: greets a plain message and routes red flags to emergency, with no fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const chat = createDemoChatProvider();
    const plain = await chat.chat({
      messages: [{ role: "user", content: "I have a headache since morning" }],
      signal: signal(),
    });
    expect(plain.text).toContain("When did this start");

    const redFlag = await chat.chat({
      messages: [{ role: "user", content: "Mujhe seene mein dard ho raha hai" }],
      signal: signal(),
    });
    expect(redFlag.text).toContain("112");

    const hindiPlain = await chat.chat({
      messages: [{ role: "user", content: "कल रात से चक्कर और बुखार आ रहा है" }],
      languageTag: "hi",
      signal: signal(),
    });
    expect(hindiPlain.text).toMatch(/[\u0900-\u097F]/);

    expect(plain.provider).toBe("demo-fixture");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("language routing", () => {
  it("allows each route only for its tiers", () => {
    expect(supportsRoute("asr", "transcribe_only")).toBe(true);
    expect(supportsRoute("asr", "text_only")).toBe(false);
    expect(supportsRoute("tts", "voice_no_tts")).toBe(false);
    expect(supportsRoute("translate", "full_voice")).toBe(true);
    expect(supportsRoute("ocr", "record_only")).toBe(true);
    expect(supportsRoute("ocr", "unsupported")).toBe(false);
  });

  it("refuses an unsupported language instead of switching to another", () => {
    expect(errorCode(() => selectLanguage(bundledRegistry, "translate", "ar"))).toBe("unsupported_language");
    expect(errorCode(() => selectLanguage(bundledRegistry, "asr", "xx-unknown"))).toBe("unsupported_language");
  });

  it("finds a region-tagged language through its base tag", () => {
    expect(selectLanguage(bundledRegistry, "tts", "hi-IN").bcp47).toBe("hi");
  });
});

describe("withTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("rejects with timeout at 15 seconds when the provider never answers", async () => {
    vi.useFakeTimers();
    const pending = withTimeout(() => new Promise<never>(() => undefined));
    const assertion = expect(pending).rejects.toMatchObject({ code: "timeout" });

    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });

  it("passes a result through and maps provider failures to typed codes", async () => {
    await expect(withTimeout(async () => "ok")).resolves.toBe("ok");
    await expect(withTimeout(async () => Promise.reject(new ProviderHttpError(429)))).rejects.toMatchObject({
      code: "rate_limited",
    });
    await expect(withTimeout(async () => Promise.reject(new Error("boom")))).rejects.toMatchObject({
      code: "provider_error",
    });
    expect(mapProviderError(new ProviderHttpError(500)).code).toBe("provider_error");
  });
});

describe("Sarvam adapters", () => {
  const apiKey = "synthetic-key-0123456789";

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }

  it("send the key only in the auth header, never in the URL or body", async () => {
    const seen: { url: string; body: string; headers: Headers }[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), body: String(init?.body ?? ""), headers: new Headers(init?.headers) });
      return jsonResponse({ translated_text: "I take one tablet." });
    }) as typeof fetch;
    const providers = createSarvamProviders({ apiKey, fetch: fakeFetch });

    const reply = await providers.translate.translate({
      languageTag: "hi",
      targetTag: "en",
      text: "synthetic",
      consentId,
      signal: signal(),
    });

    expect(reply.text).toBe("I take one tablet.");
    expect(seen[0]?.headers.get("api-subscription-key")).toBe(apiKey);
    expect(seen[0]?.url).not.toContain(apiKey);
    expect(seen[0]?.body).not.toContain(apiKey);
  });

  it("maps an HTTP 429 to rate_limited and a malformed reply to provider_error", async () => {
    const limited = createSarvamProviders({
      apiKey,
      fetch: (async () => new Response("", { status: 429 })) as typeof fetch,
    });
    await expect(
      withTimeout((s) => limited.tts.speak({ languageTag: "hi", consentId, signal: s, text: "x" })),
    ).rejects.toMatchObject({ code: "rate_limited" });

    const malformed = createSarvamProviders({
      apiKey,
      fetch: (async () => jsonResponse({ unexpected: true })) as typeof fetch,
    });
    await expect(
      withTimeout((s) => malformed.tts.speak({ languageTag: "hi", consentId, signal: s, text: "x" })),
    ).rejects.toMatchObject({ code: "provider_error" });
  });
});

describe("Whisper HTTP adapter", () => {
  const apiKey = "synthetic-whisper-key-0123456789";
  const apiUrl = "https://asr.example.test/v1/audio/transcriptions";

  it("sends multipart audio and keeps the key out of the URL and form", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ transcript: "Synthetic transcript" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const provider = createWhisperAsrProvider({ apiKey, apiUrl, fetch: fakeFetch });
    const controller = new AbortController();

    const reply = await provider.transcribe({
      languageTag: "hi-Latn",
      consentId,
      signal: controller.signal,
      audio: new Uint8Array([1, 2, 3]),
    });

    expect(reply).toEqual({ provider: "whisper", model: "whisper-1", transcript: "Synthetic transcript" });
    expect(seen[0]?.url).toBe(apiUrl);
    expect(seen[0]?.url).not.toContain(apiKey);
    expect(seen[0]?.init.signal).toBe(controller.signal);
    expect(new Headers(seen[0]?.init.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
    const form = seen[0]?.init.body;
    expect(form).toBeInstanceOf(FormData);
    if (form instanceof FormData) {
      expect(form.get("model")).toBe("whisper-1");
      expect(form.get("language")).toBe("hi");
      expect(form.get("file")).toBeInstanceOf(File);
      expect(JSON.stringify([...form.entries()])).not.toContain(apiKey);
    }
  });

  it("maps HTTP 429 and malformed responses to provider errors", async () => {
    const limited = createWhisperAsrProvider({
      apiKey,
      apiUrl,
      fetch: (async () => new Response("", { status: 429 })) as typeof fetch,
    });
    await expect(
      withTimeout((signal) =>
        limited.transcribe({ languageTag: "en", consentId, signal, audio: new Uint8Array([1]) }),
      ),
    ).rejects.toMatchObject({ code: "rate_limited" });

    const malformed = createWhisperAsrProvider({
      apiKey,
      apiUrl,
      fetch: (async () => new Response(JSON.stringify({ text: "wrong field" }), { status: 200 })) as typeof fetch,
    });
    await expect(
      withTimeout((signal) =>
        malformed.transcribe({ languageTag: "en", consentId, signal, audio: new Uint8Array([1]) }),
      ),
    ).rejects.toMatchObject({ code: "provider_error" });

    const invalidJson = createWhisperAsrProvider({
      apiKey,
      apiUrl,
      fetch: (async () => new Response("not-json", { status: 200 })) as typeof fetch,
    });
    await expect(
      withTimeout((signal) =>
        invalidJson.transcribe({ languageTag: "en", consentId, signal, audio: new Uint8Array([1]) }),
      ),
    ).rejects.toMatchObject({ code: "provider_error" });
  });
});

describe("createProviders", () => {
  it("uses fixtures in demo mode without a key", () => {
    const result = createProviders({ demoMode: true });
    expect(result.configured).toBe(true);
    expect(result.mode).toBe("demo");
    expect(result.providers).toBeDefined();
  });

  it("never lets a live provider setting override demo mode", () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const result = createProviders({
      demoMode: true,
      providerMode: "whisper",
      whisperApiKey: "synthetic-whisper-key-0123456789",
      whisperApiUrl: "https://asr.example.test/v1/audio/transcriptions",
      fetch: fetchSpy,
    });
    expect(result.mode).toBe("demo");
    expect(result.configured).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("has no providers in live Sarvam mode without a key", () => {
    expect(createProviders({ demoMode: false, sarvamKey: "  " })).toEqual({
      providers: undefined,
      configured: false,
      mode: "sarvam",
      supportedRoutes: ["asr", "translate", "tts", "ocr", "extract", "lid"],
    });
  });

  it("uses only the ASR adapter in Whisper mode", () => {
    const result = createProviders({
      demoMode: false,
      providerMode: "whisper",
      whisperApiKey: "synthetic-whisper-key-0123456789",
      whisperApiUrl: "https://asr.example.test/v1/audio/transcriptions",
    });
    expect(result).toMatchObject({ configured: true, mode: "whisper", supportedRoutes: ["asr"] });
    expect(result.providers?.asr).toBeDefined();
    expect(result.providers?.translate).toBeUndefined();
    expect(
      createProviders({ demoMode: false, providerMode: "whisper", whisperApiKey: "synthetic" }).configured,
    ).toBe(false);
  });

  it("uses the Sarvam adapters in live mode with a key", () => {
    const result = createProviders({ demoMode: false, sarvamKey: "synthetic-key-0123456789" });
    expect(result.configured).toBe(true);
    expect(result.mode).toBe("sarvam");
    expect(result.providers).toBeDefined();
  });

  it("layers Smallest.ai Lightning v3.1 Pro TTS when smallestKey is provided in live mode", () => {
    const result = createProviders({
      demoMode: false,
      sarvamKey: "synthetic-key-0123456789",
      smallestKey: "synthetic-smallest-0123456789",
    });
    expect(result.configured).toBe(true);
    expect(result.providers?.tts).toBeDefined();
  });

  it("keeps Sarvam primary for its routes when geminiKey is also configured in sarvam mode", async () => {
    const requestedUrls: string[] = [];
    const fetchStub: typeof fetch = async (url) => {
      requestedUrls.push(String(url));
      const u = String(url);
      if (u.includes("generativelanguage.googleapis.com")) {
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: "When did fever start?" }] } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  facts: [{ key: "symptom", value: "fever", span: "bukhar", source: "patient" }],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const result = createProviders({
      demoMode: false,
      providerMode: "sarvam",
      sarvamKey: "synthetic-sarvam-0123456789",
      geminiKey: "synthetic-gemini-0123456789",
      fetch: fetchStub,
    });
    expect(result.configured).toBe(true);
    const extractOut = await result.providers?.extract?.extract({
      languageTag: "hi-Latn",
      consentId,
      signal: signal(),
      transcript: "bukhar",
    });
    expect(extractOut?.provider).toBe("sarvam");
    const chatOut = await result.providers?.chat?.chat({
      messages: [{ role: "user", content: "bukhar hai" }],
      signal: signal(),
    });
    expect(chatOut?.provider).toBe("gemini");
    expect(requestedUrls.some((u) => u.includes("generativelanguage.googleapis.com"))).toBe(true);
  });
});

describe("Smallest.ai Lightning TTS adapter", () => {
  it("sends Bearer auth, lightning_v3.1_pro model, and mapped Indic language", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const provider = createSmallestTtsProvider({
      apiKey: "synthetic-smallest-key-0123456789",
      fetch: (async (url, init) => {
        capturedUrl = String(url);
        capturedInit = init;
        return new Response(new Uint8Array([82, 73, 70, 70]), {
          status: 200,
          headers: { "content-type": "audio/wav" },
        });
      }) as typeof fetch,
    });

    const out = await withTimeout((sig) =>
      provider.speak({ languageTag: "hi-Latn", consentId, signal: sig, text: "Kal raat se chakkar aa raha hai" }),
    );
    expect(capturedUrl).toBe("https://waves-api.smallest.ai/api/v1/lightning/get_speech");
    expect(new Headers(capturedInit?.headers).get("authorization")).toBe("Bearer synthetic-smallest-key-0123456789");
    expect(JSON.parse(String(capturedInit?.body))).toMatchObject({
      model: "lightning_v3.1_pro",
      language: "hi",
      voice_id: "meher",
      output_format: "wav",
    });
    expect(out.provider).toBe("smallest");
    expect(out.model).toBe("lightning_v3.1_pro");
    expect(out.audioBase64).toBe(Buffer.from([82, 73, 70, 70]).toString("base64"));
  });
});
