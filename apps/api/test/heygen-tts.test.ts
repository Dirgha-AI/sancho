import { describe, expect, it, vi } from "vitest";
import { createHeyGenTtsProvider, createHeyGenTtsProviderSet } from "../src/providers/heygen-tts.js";
import { ProviderHttpError } from "../src/providers/timeout.js";

const signal = () => new AbortController().signal;
const MP3_BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x44, 0x01, 0x02]);

function stubFetch(status: number, bytes: Uint8Array) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return { ok: status >= 200 && status < 300, status, arrayBuffer: async () => bytes.buffer } as Response;
  }) as unknown as typeof fetch;
  return { fetch: fetchFn, calls };
}

describe("HeyGen TTS provider (OpenRouter audio speech)", () => {
  it("synthesises mp3 with model/voice/input and bearer auth", async () => {
    const { fetch, calls } = stubFetch(200, MP3_BYTES);
    const provider = createHeyGenTtsProvider({ apiKey: "test-key", fetch });
    const out = await provider.speak({
      languageTag: "en",
      consentId: "10000000-0000-4000-8000-000000000001",
      signal: signal(),
      text: "Hello, this is Sancho.",
    });
    expect(out.provider).toBe("heygen");
    expect(out.model).toBe("heygen/heygen-voice-1-turbo");
    const decoded = Buffer.from(out.audioBase64, "base64");
    expect(decoded.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(decoded.subarray(44).equals(Buffer.from(MP3_BYTES))).toBe(true);
    expect(calls[0]?.url).toBe("https://openrouter.ai/api/v1/audio/speech");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer test-key");
    const body = JSON.parse(String(calls[0]?.init.body)) as { model: string; voice: string; input: string };
    expect(body.model).toBe("heygen/heygen-voice-1-turbo");
    expect(body.voice).toBe("bram");
    expect(body.input).toBe("Hello, this is Sancho.");
  });

  it("maps voice role to the request body voice (agent bram, kamala nadine, env applies to agent only)", async () => {
    const base = {
      languageTag: "en",
      consentId: "10000000-0000-4000-8000-000000000001",
      signal: signal(),
      text: "hello",
    };
    const bodyVoice = (init: RequestInit | undefined): string =>
      (JSON.parse(String(init?.body)) as { voice: string }).voice;

    const { fetch, calls } = stubFetch(200, MP3_BYTES);
    const provider = createHeyGenTtsProvider({ apiKey: "k", env: {}, fetch });
    await provider.speak({ ...base, voice: "agent" });
    await provider.speak(base);
    await provider.speak({ ...base, voice: "kamala" });
    expect(calls.map((c) => bodyVoice(c.init))).toEqual(["bram", "bram", "nadine"]);

    const envStub = stubFetch(200, MP3_BYTES);
    const envProvider = createHeyGenTtsProvider({
      apiKey: "k",
      env: { SANCHO_HEYGEN_TTS_VOICE: "gareth" },
      fetch: envStub.fetch,
    });
    await envProvider.speak({ ...base, voice: "agent" });
    await envProvider.speak({ ...base, voice: "kamala" });
    expect(envStub.calls.map((c) => bodyVoice(c.init))).toEqual(["gareth", "nadine"]);
  });

  it("throws ProviderHttpError on non-2xx", async () => {
    const { fetch } = stubFetch(429, new Uint8Array());
    const provider = createHeyGenTtsProvider({ apiKey: "k", fetch });
    await expect(
      provider.speak({
        languageTag: "en",
        consentId: "10000000-0000-4000-8000-000000000001",
        signal: signal(),
        text: "hello",
      }),
    ).rejects.toBeInstanceOf(ProviderHttpError);
  });

  it("provider set is undefined without a key", () => {
    expect(createHeyGenTtsProviderSet({ apiKey: "", fetch: fetch })).toBeUndefined();
    expect(createHeyGenTtsProviderSet({ apiKey: "k", fetch: fetch })?.tts).toBeDefined();
  });
});
