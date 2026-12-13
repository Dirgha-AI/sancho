import { describe, expect, it, vi } from "vitest";
import { createElevenLabsProviderSet, createElevenLabsTtsProvider } from "../src/providers/elevenlabs.js";
import { ProviderHttpError } from "../src/providers/timeout.js";

const signal = () => new AbortController().signal;
const MP3_BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x44, 0x01, 0x02, 0x03]);

function stubFetch(status: number, bytes: Uint8Array) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return { ok: status >= 200 && status < 300, status, arrayBuffer: async () => bytes.buffer } as Response;
  }) as unknown as typeof fetch;
  return { fetch: fetchFn, calls };
}

describe("ElevenLabs TTS provider", () => {
  it("synthesises mp3 audio with the configured voice and xi-api-key header", async () => {
    const { fetch, calls } = stubFetch(200, MP3_BYTES);
    const provider = createElevenLabsTtsProvider({ apiKey: "test-key", voiceId: "voice-123", model: "eleven_multilingual_v2", fetch });
    const out = await provider.speak({
      languageTag: "hi-IN",
      consentId: "10000000-0000-4000-8000-000000000001",
      signal: signal(),
      text: "नमस्ते, मैं साँचो हूँ।",
    });
    expect(out.provider).toBe("elevenlabs");
    expect(out.model).toBe("eleven_multilingual_v2");
    expect(Buffer.from(out.audioBase64, "base64").equals(Buffer.from(MP3_BYTES))).toBe(true);
    expect(calls[0]?.url).toBe("https://api.elevenlabs.io/v1/text-to-speech/voice-123");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["xi-api-key"]).toBe("test-key");
    const body = JSON.parse(String(calls[0]?.init.body)) as { text: string; model_id: string };
    expect(body.text).toBe("नमस्ते, मैं साँचो हूँ।");
    expect(body.model_id).toBe("eleven_multilingual_v2");
  });

  it("throws ProviderHttpError on non-2xx", async () => {
    const { fetch } = stubFetch(401, new Uint8Array());
    const provider = createElevenLabsTtsProvider({ apiKey: "bad", fetch });
    await expect(
      provider.speak({
        languageTag: "en",
        consentId: "10000000-0000-4000-8000-000000000001",
        signal: signal(),
        text: "hello",
      }),
    ).rejects.toBeInstanceOf(ProviderHttpError);
  });

  it("provider set is undefined without a key (demo fixture stays)", () => {
    expect(createElevenLabsProviderSet({ env: {}, fetch: fetch })).toBeUndefined();
    expect(createElevenLabsProviderSet({ env: { ELEVENLABS_API_KEY: "k" }, fetch: fetch })?.tts).toBeDefined();
  });
});
