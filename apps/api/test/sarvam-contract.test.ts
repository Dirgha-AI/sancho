import { createConsentId } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createSarvamProviders, SARVAM_LIVE_VERIFICATION } from "../src/providers/sarvam.js";
import { withTimeout } from "../src/providers/timeout.js";

// Recorded-response contract tests. Response bodies below copy the shapes documented on
// docs.sarvam.ai (speech-to-text and text-to-speech REST pages, fetched 2026-12-05).
// No network and no live key are used: live verification stays pending (H1).
const consentId = createConsentId();
const apiKey = "synthetic-sarvam-key-0123456789";

function signal(): AbortSignal {
  return new AbortController().signal;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("Sarvam recorded-response contract", () => {
  it("marks live verification pending instead of claiming a live pass", () => {
    expect(SARVAM_LIVE_VERIFICATION).toBe("pending: Salik key (H1)");
  });

  it("transcribes with model, mode, IN language code and pack keyterms, key only in the header", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const providers = createSarvamProviders({
      apiKey,
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        seen.push({ url: String(url), init: init ?? {} });
        return jsonResponse({
          request_id: "synthetic-request-1",
          transcript: "मुझे सीने में दर्द है",
          language_code: "hi-IN",
          language_probability: 1,
        });
      }) as typeof fetch,
    });

    const reply = await providers.asr.transcribe({
      languageTag: "hi",
      consentId,
      signal: signal(),
      audio: new Uint8Array([1, 2, 3]),
      keyterms: ["सीने में दर्द"],
    });

    expect(reply).toEqual({ provider: "sarvam", model: "saaras:v4", transcript: "मुझे सीने में दर्द है" });
    expect(seen[0]?.url).toBe("https://api.sarvam.ai/speech-to-text");
    expect(seen[0]?.url).not.toContain(apiKey);
    expect(new Headers(seen[0]?.init.headers).get("api-subscription-key")).toBe(apiKey);
    const form = seen[0]?.init.body;
    expect(form).toBeInstanceOf(FormData);
    if (form instanceof FormData) {
      expect(form.get("model")).toBe("saaras:v4");
      expect(form.get("mode")).toBe("transcribe");
      expect(form.get("language_code")).toBe("hi-IN");
      expect(form.get("keyterms")).toBe(JSON.stringify(["सीने में दर्द"]));
      expect(JSON.stringify([...form.entries()])).not.toContain(apiKey);
    }
  });

  it("maps a malformed ASR reply to provider_error", async () => {
    const providers = createSarvamProviders({
      apiKey,
      fetch: (async () => jsonResponse({ request_id: "synthetic-request-2" })) as typeof fetch,
    });
    await expect(
      withTimeout((s) =>
        providers.asr.transcribe({ languageTag: "hi", consentId, signal: s, audio: new Uint8Array([9]) }),
      ),
    ).rejects.toMatchObject({ code: "provider_error" });
  });

  it("speaks with text, IN language code and bulbul:v4-flash, and returns audios[0]", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const providers = createSarvamProviders({
      apiKey,
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        seen.push({ url: String(url), init: init ?? {} });
        return jsonResponse({ request_id: "synthetic-request-3", audios: ["UklGRsynthetic"] });
      }) as typeof fetch,
    });

    const reply = await providers.tts.speak({
      languageTag: "hi",
      consentId,
      signal: signal(),
      text: "आपकी आवाज़ तभी रिकॉर्ड होगी जब आप अनुमति देंगे।",
    });

    expect(reply).toEqual({ provider: "sarvam", model: "bulbul:v4-flash", audioBase64: "UklGRsynthetic" });
    expect(seen[0]?.url).toBe("https://api.sarvam.ai/text-to-speech");
    expect(JSON.parse(String(seen[0]?.init.body))).toEqual({
      text: "आपकी आवाज़ तभी रिकॉर्ड होगी जब आप अनुमति देंगे।",
      language_code: "hi-IN",
      model: "bulbul:v4-flash",
    });
    expect(new Headers(seen[0]?.init.headers).get("api-subscription-key")).toBe(apiKey);
  });

  it("reads the detected language back for language identification", async () => {
    const providers = createSarvamProviders({
      apiKey,
      fetch: (async () =>
        jsonResponse({
          request_id: "synthetic-request-4",
          transcript: "synthetic",
          language_code: "hi-IN",
          language_probability: 0.99,
        })) as typeof fetch,
    });
    const reply = await providers.lid.identify({
      languageTag: "unknown",
      consentId,
      signal: signal(),
      audio: new Uint8Array([7]),
    });
    expect(reply).toEqual({ provider: "sarvam", model: "saaras:v4", languageTag: "hi-IN" });
  });
});
