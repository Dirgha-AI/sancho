import { createConsentId } from "@sancho/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProviders } from "../src/providers/factory.js";
import {
  SANCHO_SPEECH_DEFAULTS,
  createSanchoSpeechAsrProvider,
  createSanchoSpeechProviderSet,
  createSanchoSpeechTtsProvider,
} from "../src/providers/sancho-speech.js";
import { ProviderHttpError, withTimeout } from "../src/providers/timeout.js";

const CONSENT_ID = createConsentId();
const ORIGINAL_SANCHO_SPEECH_URL = process.env.SANCHO_SPEECH_URL;

function makeSignal(): AbortSignal {
  return new AbortController().signal;
}

interface CapturedCall {
  readonly url: string;
  readonly init: RequestInit;
}

afterEach(() => {
  if (ORIGINAL_SANCHO_SPEECH_URL === undefined) {
    delete process.env.SANCHO_SPEECH_URL;
  } else {
    process.env.SANCHO_SPEECH_URL = ORIGINAL_SANCHO_SPEECH_URL;
  }
});

describe("sancho-speech defaults", () => {
  it("exposes expected service paths and model identifiers", () => {
    expect(SANCHO_SPEECH_DEFAULTS).toEqual({
      provider: "sancho-speech",
      asrPath: "/v1/stt",
      ttsPath: "/v1/tts",
      asrModel: "whisper-small",
      ttsModel: "piper-hi-pratham",
    });
  });

  it("rejects a blank baseUrl", () => {
    expect(() => createSanchoSpeechAsrProvider({ baseUrl: "   " })).toThrow();
    expect(() => createSanchoSpeechTtsProvider({ baseUrl: "" })).toThrow();
  });
});

describe("sancho-speech ASR adapter", () => {
  it("posts multipart FormData with audio, normalized language, and final=true", async () => {
    const calls: CapturedCall[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ text: "मुझे कल से बुखार है", language: "hi" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const provider = createSanchoSpeechAsrProvider({
      baseUrl: "http://10.0.8.4:8000/",
      fetch: fakeFetch,
    });
    const controller = new AbortController();
    const audioBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02]);

    const result = await provider.transcribe({
      languageTag: "hi-Latn",
      consentId: CONSENT_ID,
      signal: controller.signal,
      audio: audioBytes,
      fixtureId: "demo-asr",
    });

    expect(result).toEqual({
      provider: "sancho-speech",
      model: "whisper-small",
      transcript: "मुझे कल से बुखार है",
      languageTag: "hi",
    });

    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (call === undefined) throw new Error("expected captured fetch call");
    expect(call.url).toBe("http://10.0.8.4:8000/v1/stt");
    expect(call.init.method).toBe("POST");
    expect(call.init.signal).toBe(controller.signal);
    expect(call.init.body).toBeInstanceOf(FormData);
    if (!(call.init.body instanceof FormData)) throw new Error("expected FormData body");

    const form = call.init.body;
    expect(form.get("language")).toBe("hi");
    expect(form.get("final")).toBe("true");
    const uploaded = form.get("audio");
    expect(uploaded).toBeInstanceOf(File);
    if (uploaded instanceof File) {
      expect(uploaded.name).toBe("audio.webm");
      expect(new Uint8Array(await uploaded.arrayBuffer())).toEqual(audioBytes);
    }
  });

  it("tags RIFF WAVE payloads with audio.wav filename", async () => {
    const calls: CapturedCall[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ text: "hello", language: "en" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]);
    const provider = createSanchoSpeechAsrProvider({ baseUrl: "http://127.0.0.1:8000", fetch: fakeFetch });
    await provider.transcribe({
      languageTag: "en",
      consentId: CONSENT_ID,
      signal: makeSignal(),
      audio: wavBytes,
    });

    const body = calls[0]?.init.body;
    expect(body).toBeInstanceOf(FormData);
    if (!(body instanceof FormData)) throw new Error("expected FormData body");
    const uploaded = body.get("audio");
    expect(uploaded).toBeInstanceOf(File);
    if (uploaded instanceof File) {
      expect(uploaded.name).toBe("audio.wav");
    }
  });

  it("handles empty or silent ASR responses cleanly without crashing", async () => {
    const provider = createSanchoSpeechAsrProvider({
      baseUrl: "http://127.0.0.1:8000",
      fetch: (async () =>
        new Response(JSON.stringify({ text: "" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as typeof fetch,
    });

    const result = await provider.transcribe({
      languageTag: "en",
      consentId: CONSENT_ID,
      signal: makeSignal(),
      audio: new Uint8Array([1, 2, 3, 4]),
    });

    expect(result).toEqual({
      provider: "sancho-speech",
      model: "whisper-small",
      transcript: "",
    });
  });

  it("throws ProviderHttpError on HTTP 500 and maps via withTimeout", async () => {
    const provider = createSanchoSpeechAsrProvider({
      baseUrl: "http://127.0.0.1:8000",
      fetch: (async () => new Response("internal error", { status: 500 })) as typeof fetch,
    });

    const direct = provider.transcribe({
      languageTag: "hi",
      consentId: CONSENT_ID,
      signal: makeSignal(),
      audio: new Uint8Array([1, 2, 3]),
    });
    await expect(direct).rejects.toBeInstanceOf(ProviderHttpError);
    await expect(direct).rejects.toMatchObject({ status: 500 });

    await expect(
      withTimeout((sig) =>
        provider.transcribe({
          languageTag: "hi",
          consentId: CONSENT_ID,
          signal: sig,
          audio: new Uint8Array([1, 2, 3]),
        }),
      ),
    ).rejects.toMatchObject({ code: "provider_error" });
  });

  it("throws ProviderHttpError(502) on malformed ASR response payloads", async () => {
    const missingField = createSanchoSpeechAsrProvider({
      baseUrl: "http://127.0.0.1:8000",
      fetch: (async () => new Response(JSON.stringify({ transcript: "wrong-key" }), { status: 200 })) as typeof fetch,
    });
    await expect(
      missingField.transcribe({
        languageTag: "en",
        consentId: CONSENT_ID,
        signal: makeSignal(),
        audio: new Uint8Array([1]),
      }),
    ).rejects.toMatchObject({ status: 502 });

    const invalidJson = createSanchoSpeechAsrProvider({
      baseUrl: "http://127.0.0.1:8000",
      fetch: (async () => new Response("not-json", { status: 200 })) as typeof fetch,
    });
    await expect(
      invalidJson.transcribe({
        languageTag: "en",
        consentId: CONSENT_ID,
        signal: makeSignal(),
        audio: new Uint8Array([1]),
      }),
    ).rejects.toMatchObject({ status: 502 });
  });
});

describe("sancho-speech TTS adapter", () => {
  it("posts JSON { text, language } and encodes returned WAV bytes to base64", async () => {
    const calls: CapturedCall[] = [];
    const wavBytes = new Uint8Array([82, 73, 70, 70, 36, 0, 0, 0, 87, 65, 86, 69]);
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(wavBytes, {
        status: 200,
        headers: { "content-type": "audio/wav" },
      });
    }) as typeof fetch;

    const provider = createSanchoSpeechTtsProvider({
      baseUrl: "http://10.0.8.4:8000",
      fetch: fakeFetch,
    });
    const controller = new AbortController();

    const result = await provider.speak({
      text: "कृपया आराम करें और पानी पिएँ।",
      languageTag: "hi-IN",
      consentId: CONSENT_ID,
      signal: controller.signal,
    });

    expect(result).toEqual({
      provider: "sancho-speech",
      model: "piper-hi-pratham",
      audioBase64: Buffer.from(wavBytes).toString("base64"),
    });

    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (call === undefined) throw new Error("expected captured fetch call");
    expect(call.url).toBe("http://10.0.8.4:8000/v1/tts");
    expect(call.init.method).toBe("POST");
    expect(call.init.signal).toBe(controller.signal);
    expect(new Headers(call.init.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(call.init.body))).toEqual({
      text: "कृपया आराम करें और पानी पिएँ।",
      language: "hi",
    });
  });

  it("throws ProviderHttpError on HTTP 500 and ProviderHttpError(502) on empty audio", async () => {
    const failing = createSanchoSpeechTtsProvider({
      baseUrl: "http://127.0.0.1:8000",
      fetch: (async () => new Response("server failure", { status: 500 })) as typeof fetch,
    });
    await expect(
      failing.speak({ text: "hello", languageTag: "en", consentId: CONSENT_ID, signal: makeSignal() }),
    ).rejects.toMatchObject({ status: 500 });

    const emptyAudio = createSanchoSpeechTtsProvider({
      baseUrl: "http://127.0.0.1:8000",
      fetch: (async () => new Response(new Uint8Array(0), { status: 200 })) as typeof fetch,
    });
    await expect(
      emptyAudio.speak({ text: "hello", languageTag: "en", consentId: CONSENT_ID, signal: makeSignal() }),
    ).rejects.toMatchObject({ status: 502 });
  });
});

describe("createSanchoSpeechProviderSet and factory integration", () => {
  it("creates an { asr, tts } provider slice", async () => {
    const wavBytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
    const fakeFetch = (async (url: string | URL | Request) => {
      if (String(url).endsWith("/v1/stt")) {
        return new Response(JSON.stringify({ text: "test transcript", language: "en" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(wavBytes, {
        status: 200,
        headers: { "content-type": "audio/wav" },
      });
    }) as typeof fetch;

    const set = createSanchoSpeechProviderSet({ baseUrl: "http://127.0.0.1:8000", fetch: fakeFetch });
    const asrOut = await set.asr.transcribe({
      languageTag: "en",
      consentId: CONSENT_ID,
      signal: makeSignal(),
      audio: new Uint8Array([9, 8, 7]),
    });
    const ttsOut = await set.tts.speak({
      text: "Hello",
      languageTag: "en",
      consentId: CONSENT_ID,
      signal: makeSignal(),
    });

    expect(asrOut).toEqual({ provider: "sancho-speech", model: "whisper-small", transcript: "test transcript", languageTag: "en" });
    expect(ttsOut).toEqual({
      provider: "sancho-speech",
      model: "piper-hi-pratham",
      audioBase64: Buffer.from(wavBytes).toString("base64"),
    });
  });

  it("overrides demo fixture ASR and TTS when sanchoSpeechUrl is set while keeping other demo routes", async () => {
    const wavBytes = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]);
    const requestedUrls: string[] = [];
    const fakeFetch = (async (url: string | URL | Request) => {
      const target = String(url);
      requestedUrls.push(target);
      if (target.endsWith("/v1/stt")) {
        return new Response(JSON.stringify({ text: "live whisper transcript", language: "hi" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(wavBytes, {
        status: 200,
        headers: { "content-type": "audio/wav" },
      });
    }) as typeof fetch;

    const result = createProviders({
      demoMode: true,
      sanchoSpeechUrl: "http://127.0.0.1:8000",
      fetch: fakeFetch,
    });

    expect(result.configured).toBe(true);
    expect(result.mode).toBe("demo");
    expect(requestedUrls).toEqual([]);

    const asrOut = await result.providers?.asr?.transcribe({
      languageTag: "hi",
      consentId: CONSENT_ID,
      signal: makeSignal(),
      audio: new Uint8Array([1, 2, 3, 4]),
      fixtureId: "demo-asr",
    });
    expect(asrOut).toEqual({
      provider: "sancho-speech",
      model: "whisper-small",
      transcript: "live whisper transcript",
      languageTag: "hi",
    });

    const ttsOut = await result.providers?.tts?.speak({
      text: "नमस्ते",
      languageTag: "hi",
      consentId: CONSENT_ID,
      signal: makeSignal(),
      fixtureId: "demo-tts",
    });
    expect(ttsOut).toEqual({
      provider: "sancho-speech",
      model: "piper-hi-pratham",
      audioBase64: Buffer.from(wavBytes).toString("base64"),
    });
    expect(requestedUrls).toEqual(["http://127.0.0.1:8000/v1/stt", "http://127.0.0.1:8000/v1/tts"]);

    const chatOut = await result.providers?.chat?.chat({
      messages: [{ role: "user", content: "I have a headache since morning" }],
      signal: makeSignal(),
    });
    expect(chatOut?.provider).toBe("demo-fixture");
    expect(requestedUrls).toHaveLength(2);
  });

  it("keeps demo fixture fallback for ASR and TTS when sanchoSpeechUrl and SANCHO_SPEECH_URL are unset", async () => {
    delete process.env.SANCHO_SPEECH_URL;
    const fetchSpy = vi.fn<typeof fetch>();
    const result = createProviders({ demoMode: true, fetch: fetchSpy });

    const asrOut = await result.providers?.asr?.transcribe({
      languageTag: "hi",
      consentId: CONSENT_ID,
      signal: makeSignal(),
      audio: new Uint8Array([1, 2, 3, 4]),
    });
    const ttsOut = await result.providers?.tts?.speak({
      text: "नमस्ते",
      languageTag: "hi",
      consentId: CONSENT_ID,
      signal: makeSignal(),
    });

    expect(asrOut?.provider).toBe("demo-fixture");
    expect(ttsOut?.provider).toBe("demo-fixture");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reads SANCHO_SPEECH_URL from environment in both demo and live modes", async () => {
    process.env.SANCHO_SPEECH_URL = "http://10.0.8.4:8000";
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ text: "env speech", language: "en" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;

    const demoResult = createProviders({ demoMode: true, fetch: fakeFetch });
    const demoAsr = await demoResult.providers?.asr?.transcribe({
      languageTag: "en",
      consentId: CONSENT_ID,
      signal: makeSignal(),
      audio: new Uint8Array([1, 2, 3]),
    });
    expect(demoAsr?.provider).toBe("sancho-speech");

    const liveNoSarvam = createProviders({ demoMode: false, fetch: fakeFetch });
    expect(liveNoSarvam.configured).toBe(true);
    expect(liveNoSarvam.providers?.asr).toBeDefined();
    expect(liveNoSarvam.providers?.tts).toBeDefined();
    const liveAsr = await liveNoSarvam.providers?.asr?.transcribe({
      languageTag: "en",
      consentId: CONSENT_ID,
      signal: makeSignal(),
      audio: new Uint8Array([1, 2, 3]),
    });
    expect(liveAsr?.provider).toBe("sancho-speech");
  });

  it("layers sancho-speech ASR/TTS into live gemini mode when geminiKey is also configured", async () => {
    const fakeFetch = (async (url: string | URL | Request) => {
      if (String(url).endsWith("/v1/stt")) {
        return new Response(JSON.stringify({ text: "gemini mode speech", language: "hi" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: "[]" }] } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const result = createProviders({
      demoMode: false,
      providerMode: "gemini",
      geminiKey: "synthetic-gemini-key-0123456789",
      sanchoSpeechUrl: "http://127.0.0.1:8000",
      fetch: fakeFetch,
    });

    expect(result.configured).toBe(true);
    expect(result.providers?.extract).toBeDefined();
    expect(result.providers?.ocr).toBeDefined();
    expect(result.providers?.chat).toBeDefined();
    const asrOut = await result.providers?.asr?.transcribe({
      languageTag: "hi",
      consentId: CONSENT_ID,
      signal: makeSignal(),
      audio: new Uint8Array([1, 2, 3]),
    });
    expect(asrOut?.provider).toBe("sancho-speech");
  });
});
