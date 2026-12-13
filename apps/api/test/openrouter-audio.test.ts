import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOpenRouterAsrProvider,
  createOpenRouterAsrProviderSet,
} from "../src/providers/openrouter-audio.js";
import { ProviderHttpError } from "../src/providers/timeout.js";

const API_KEY = "synthetic-test-key";
const signal = () => new AbortController().signal;

interface CapturedCall {
  readonly url: string;
  readonly init: RequestInit;
}

function stubFetch(status: number, body: unknown): { readonly fetch: typeof fetch; readonly calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as Response;
  }) as unknown as typeof fetch;
  return { fetch: fetchFn, calls };
}

const WAV_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]);

afterEach(() => {
  delete process.env.SANCHO_OPENROUTER_ASR_MODEL;
});

describe("OpenRouter ASR provider", () => {
  it("transcribes via multipart form-data with model, language and audio file", async () => {
    const { fetch, calls } = stubFetch(200, { text: "  I have fever since yesterday  " });
    const provider = createOpenRouterAsrProvider({ apiKey: API_KEY, fetch });

    const out = await provider.transcribe({
      languageTag: "en-IN",
      consentId: "10000000-0000-4000-8000-000000000001",
      signal: signal(),
      audio: WAV_BYTES,
    });

    expect(out).toEqual({ provider: "openrouter", model: "openai/whisper-large-v3-turbo", transcript: "I have fever since yesterday" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    const form = calls[0]?.init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get("model")).toBe("openai/whisper-large-v3-turbo");
    expect(form.get("language")).toBe("en");
    const file = form.get("file") as Blob;
    expect(file).toBeInstanceOf(Blob);
    expect(file.type).toBe("audio/wav");
  });

  it("honours the SANCHO_OPENROUTER_ASR_MODEL env override", async () => {
    process.env.SANCHO_OPENROUTER_ASR_MODEL = "openai/whisper-1";
    const { fetch } = stubFetch(200, { text: "ok" });
    const provider = createOpenRouterAsrProvider({ apiKey: API_KEY, fetch });
    const out = await provider.transcribe({
      languageTag: "hi-IN",
      consentId: "10000000-0000-4000-8000-000000000001",
      signal: signal(),
      audio: WAV_BYTES,
    });
    expect(out.model).toBe("openai/whisper-1");
  });

  it("maps Hindi tags to the hi language code", async () => {
    const { fetch, calls } = stubFetch(200, { text: "बुखार है" });
    const provider = createOpenRouterAsrProvider({ apiKey: API_KEY, fetch });
    await provider.transcribe({
      languageTag: "hi-Latn",
      consentId: "10000000-0000-4000-8000-000000000001",
      signal: signal(),
      audio: WAV_BYTES,
    });
    const form = calls[0]?.init.body as FormData;
    expect(form.get("language")).toBe("hi");
  });

  it("throws ProviderHttpError on non-2xx and on a malformed body", async () => {
    const failing = stubFetch(401, { error: "nope" });
    const provider = createOpenRouterAsrProvider({ apiKey: API_KEY, fetch: failing.fetch });
    await expect(
      provider.transcribe({
        languageTag: "en",
        consentId: "10000000-0000-4000-8000-000000000001",
        signal: signal(),
        audio: WAV_BYTES,
      }),
    ).rejects.toBeInstanceOf(ProviderHttpError);

    const malformed = stubFetch(200, { unexpected: true });
    const provider2 = createOpenRouterAsrProvider({ apiKey: API_KEY, fetch: malformed.fetch });
    await expect(
      provider2.transcribe({
        languageTag: "en",
        consentId: "10000000-0000-4000-8000-000000000001",
        signal: signal(),
        audio: WAV_BYTES,
      }),
    ).rejects.toBeInstanceOf(ProviderHttpError);
  });

  it("provider set is undefined without a key (demo fixture stays in charge)", () => {
    expect(createOpenRouterAsrProviderSet({ apiKey: "", fetch: fetch })).toBeUndefined();
    expect(createOpenRouterAsrProviderSet({ apiKey: "  ", fetch: fetch })).toBeUndefined();
    expect(createOpenRouterAsrProviderSet({ apiKey: API_KEY, fetch: fetch })?.asr).toBeDefined();
  });
});
