import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OPENROUTER_CHAT,
  createOpenRouterChatProvider,
  createOpenRouterProviderSet,
  openRouterModelFromEnv,
} from "../src/providers/openrouter.js";
import { ProviderHttpError } from "../src/providers/timeout.js";

const API_KEY = "synthetic-openrouter-key-0123456789";

function signal(): AbortSignal {
  return new AbortController().signal;
}

interface CapturedRequest {
  readonly url: string;
  readonly init: RequestInit;
}

function jsonStubFetch(
  body: unknown,
  status = 200,
): { readonly fetch: typeof fetch; readonly calls: CapturedRequest[] } {
  const calls: CapturedRequest[] = [];
  const stub = async (url: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch: stub as typeof fetch, calls };
}

describe("openRouterModelFromEnv", () => {
  it("uses SANCHO_OPENROUTER_MODEL when set and falls back to OPENROUTER_CHAT.model", () => {
    expect(openRouterModelFromEnv({})).toBe(OPENROUTER_CHAT.model);
    expect(openRouterModelFromEnv({ SANCHO_OPENROUTER_MODEL: "   " })).toBe(OPENROUTER_CHAT.model);
    expect(openRouterModelFromEnv({ SANCHO_OPENROUTER_MODEL: " meta/muse-ember-1.1:free " })).toBe(
      "meta/muse-ember-1.1:free",
    );
  });
});

describe("createOpenRouterChatProvider", () => {
  const savedEnv = {
    DEMO_MODE: process.env.DEMO_MODE,
    SANCHO_OPENROUTER_MODEL: process.env.SANCHO_OPENROUTER_MODEL,
  };

  beforeEach(() => {
    delete process.env.DEMO_MODE;
    delete process.env.SANCHO_OPENROUTER_MODEL;
  });

  afterEach(() => {
    if (savedEnv.DEMO_MODE === undefined) {
      delete process.env.DEMO_MODE;
    } else {
      process.env.DEMO_MODE = savedEnv.DEMO_MODE;
    }
    if (savedEnv.SANCHO_OPENROUTER_MODEL === undefined) {
      delete process.env.SANCHO_OPENROUTER_MODEL;
    } else {
      process.env.SANCHO_OPENROUTER_MODEL = savedEnv.SANCHO_OPENROUTER_MODEL;
    }
  });

  describe("deterministic emergency shortcut", () => {
    it.each([
      { content: "I have severe chest pain since an hour", languageTag: "en", expectedHindi: false },
      { content: "Feeling breathlessness while walking", languageTag: "en", expectedHindi: false },
      { content: "She had a fainting spell", languageTag: "en", expectedHindi: false },
      { content: "There is heavy bleeding", languageTag: "en", expectedHindi: false },
      { content: "मुझे सीने में दर्द हो रहा है", languageTag: "hi", expectedHindi: true },
      { content: "साँस लेने में तकलीफ हो रही है", languageTag: "hi", expectedHindi: true },
      { content: "मरीज़ को भारी रक्तस्राव हो रहा है", languageTag: "hi", expectedHindi: true },
      { content: "Mujhe seene mein dard ho raha hai", languageTag: "hi-Latn", expectedHindi: true },
    ])("returns immediate 112 guidance without calling fetch for: $content", async ({ content, languageTag, expectedHindi }) => {
      const fetchSpy = vi.fn<typeof fetch>();
      const provider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch: fetchSpy, demoFallback: false });

      const result = await provider.chat({
        messages: [{ role: "user", content }],
        languageTag,
        signal: signal(),
      });

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.provider).toBe("deterministic-safety");
      expect(result.model).toBe("red-flag-rule-v1");
      expect(result.text).toContain("112");
      if (expectedHindi) {
        expect(result.text).toMatch(/[\u0900-\u097F]/);
      } else {
        expect(result.text).not.toMatch(/[\u0900-\u097F]/);
      }
    });

    it("checks the latest user turn for red flags", async () => {
      const fetchSpy = vi.fn<typeof fetch>();
      const provider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch: fetchSpy, demoFallback: false });

      const result = await provider.chat({
        messages: [
          { role: "user", content: "I had mild fever yesterday" },
          { role: "assistant", content: "Do you have any other symptoms?" },
          { role: "user", content: "Yes, chest pain since morning" },
        ],
        languageTag: "en",
        signal: signal(),
      });

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.provider).toBe("deterministic-safety");
      expect(result.text).toContain("112");
    });
  });

  describe("request shaping and system prompt injection", () => {
    it("sends max_tokens >= 1536, disables reasoning (enabled:false), and prepends Sancho SYSTEM_PROMPT", async () => {
      process.env.SANCHO_OPENROUTER_MODEL = "nvidia/nemotron-3.5-super-vl:free";
      const { fetch, calls } = jsonStubFetch({
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: "  When did the fever start, and can you drink water?  ",
              reasoning: "hidden thinking tokens",
            },
          },
        ],
      });
      const provider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch });
      const controller = new AbortController();

      const out = await provider.chat({
        messages: [{ role: "user", content: "I have had fever since yesterday" }],
        languageTag: "en",
        signal: controller.signal,
      });

      expect(out).toEqual({
        provider: "openrouter",
        model: "nvidia/nemotron-3.5-super-vl:free",
        text: "When did the fever start, and can you drink water?",
      });
      expect(calls).toHaveLength(1);
      const req = calls[0];
      expect(req).toBeDefined();
      if (!req) return;
      expect(req.url).toBe(OPENROUTER_CHAT.baseUrl);
      expect(req.init.signal).toBe(controller.signal);
      expect(new Headers(req.init.headers).get("authorization")).toBe(`Bearer ${API_KEY}`);

      const body = JSON.parse(String(req.init.body)) as {
        model: string;
        max_tokens: number;
        stream: boolean;
        reasoning?: unknown;
        messages: Array<{ role: string; content: string }>;
      };
      expect(body.model).toBe("nvidia/nemotron-3.5-super-vl:free");
      expect(body.max_tokens).toBeGreaterThanOrEqual(1536);
      expect(body.stream).toBe(false);
      expect(body.reasoning).toEqual({ enabled: false });
      expect(body.messages).toHaveLength(2);
      expect(body.messages[0]?.role).toBe("system");
      expect(body.messages[0]?.content).toContain("Sancho");
      expect(body.messages[0]?.content).toContain("Never diagnose");
      expect(body.messages[0]?.content).toContain("112");
      expect(body.messages[0]?.content).toContain("Under 45 words");
      expect(body.messages[0]?.content).toContain("Reply in English using Latin script.");
      expect(body.messages[1]).toEqual({ role: "user", content: "I have had fever since yesterday" });
    });

    it("omits the reasoning guard for muse-ember models (endpoint-rejected, live-probed)", async () => {
      process.env.SANCHO_OPENROUTER_MODEL = "meta/muse-ember-1.1:free";
      const { fetch, calls } = jsonStubFetch({
        choices: [{ message: { content: "Noted. Since when?" } }],
      });
      const provider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch });
      await provider.chat({
        messages: [{ role: "user", content: "I have had fever since yesterday" }],
        languageTag: "en",
        signal: signal(),
      });
      const body = JSON.parse(String(calls[0]?.init.body)) as { reasoning?: unknown };
      expect(body.reasoning).toBeUndefined();
    });

    it("locks the reply language from languageTag (Hindi -> Devanagari)", async () => {
      const { fetch, calls } = jsonStubFetch({
        choices: [{ message: { content: "बुखार कब से है?" } }],
      });
      const provider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch });

      await provider.chat({
        messages: [{ role: "user", content: "मुझे बुखार है" }],
        languageTag: "hi",
        signal: signal(),
      });

      const body = JSON.parse(String(calls[0]?.init.body)) as { messages: Array<{ role: string; content: string }> };
      expect(body.messages[0]?.content).toContain("Reply in Hindi using Devanagari script.");
    });

    it("enforces minimum 1536 max_tokens when caller passes smaller maxTokens and preserves larger values", async () => {
      const { fetch, calls } = jsonStubFetch({
        choices: [{ message: { content: "How long have you felt dizzy?" } }],
      });
      const provider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch });

      await provider.chat({
        messages: [{ role: "user", content: "I feel dizzy" }],
        maxTokens: 512,
        signal: signal(),
      });
      await provider.chat({
        messages: [{ role: "user", content: "I feel dizzy" }],
        maxTokens: 2048,
        signal: signal(),
      });

      expect(calls).toHaveLength(2);
      const firstBody = JSON.parse(String(calls[0]?.init.body)) as { max_tokens: number };
      const secondBody = JSON.parse(String(calls[1]?.init.body)) as { max_tokens: number };
      expect(firstBody.max_tokens).toBe(1536);
      expect(secondBody.max_tokens).toBe(2048);
    });

    it("does not prepend SYSTEM_PROMPT when caller already provides a system message", async () => {
      const { fetch, calls } = jsonStubFetch({
        choices: [{ message: { content: "Noted." } }],
      });
      const provider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch });

      await provider.chat({
        messages: [
          { role: "system", content: "Caller-supplied system prompt." },
          { role: "user", content: "I have a cough" },
        ],
        signal: signal(),
      });

      const body = JSON.parse(String(calls[0]?.init.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      expect(body.messages).toEqual([
        { role: "system", content: "Caller-supplied system prompt." },
        { role: "user", content: "I have a cough" },
      ]);
    });
  });

  describe("strict error behavior when demoFallback is false or unset outside DEMO_MODE", () => {
    it("throws ProviderHttpError(502) when content is null (reasoning exhaustion) and demoFallback is false", async () => {
      process.env.DEMO_MODE = "true";
      const { fetch } = jsonStubFetch({
        choices: [
          {
            finish_reason: "length",
            message: { role: "assistant", content: null, reasoning: "Spent budget thinking..." },
          },
        ],
      });
      const provider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch, demoFallback: false });

      const pending = provider.chat({
        messages: [{ role: "user", content: "Fever since yesterday" }],
        signal: signal(),
      });
      await expect(pending).rejects.toBeInstanceOf(ProviderHttpError);
      await expect(pending).rejects.toMatchObject({ status: 502 });
    });

    it("throws ProviderHttpError(502) when demoFallback is unset and DEMO_MODE is unset", async () => {
      const { fetch } = jsonStubFetch({
        choices: [{ message: { content: "   " } }],
      });
      const provider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch });

      await expect(
        provider.chat({
          messages: [{ role: "user", content: "Fever since yesterday" }],
          signal: signal(),
        }),
      ).rejects.toMatchObject({ status: 502 });
    });

    it("throws ProviderHttpError(429) on rate limit when demoFallback is false", async () => {
      const { fetch } = jsonStubFetch({ error: "rate limited" }, 429);
      const provider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch, demoFallback: false });

      const pending = provider.chat({
        messages: [{ role: "user", content: "Mild headache" }],
        signal: signal(),
      });
      await expect(pending).rejects.toBeInstanceOf(ProviderHttpError);
      await expect(pending).rejects.toMatchObject({ status: 429 });
    });
  });

  describe("graceful demo fallback when demoFallback is enabled or DEMO_MODE=true", () => {
    it("falls back to createDemoChatProvider when upstream returns content: null", async () => {
      const { fetch, calls } = jsonStubFetch({
        choices: [{ finish_reason: "length", message: { content: null, reasoning: "thinking" } }],
      });
      const provider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch, demoFallback: true });

      const out = await provider.chat({
        messages: [{ role: "user", content: "कल रात से चक्कर और बुखार आ रहा है" }],
        languageTag: "hi",
        signal: signal(),
      });

      expect(calls).toHaveLength(1);
      expect(out.provider).toBe("demo-fixture");
      expect(out.model).toBe("fixture-v1");
      expect(out.text).toMatch(/[\u0900-\u097F]/);
    });

    it.each([402, 404, 429, 500, 502, 503])(
      "falls back to createDemoChatProvider on HTTP %i when demoFallback is true",
      async (status) => {
        const { fetch, calls } = jsonStubFetch({ error: "upstream error" }, status);
        const provider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch, demoFallback: true });

        const out = await provider.chat({
          messages: [{ role: "user", content: "I have mild fever since last night" }],
          languageTag: "en",
          signal: signal(),
        });

        expect(calls).toHaveLength(1);
        expect(out.provider).toBe("demo-fixture");
        expect(out.model).toBe("fixture-v1");
        expect(out.text).toContain("fever or dizziness");
      },
    );

    it("falls back to createDemoChatProvider on network/timeout fetch error when demoFallback is true", async () => {
      const networkFetch = vi.fn<typeof fetch>(async () => {
        throw new TypeError("fetch failed");
      });
      const networkProvider = createOpenRouterChatProvider({
        apiKey: API_KEY,
        fetch: networkFetch,
        demoFallback: true,
      });

      const netOut = await networkProvider.chat({
        messages: [{ role: "user", content: "Mild stomach ache since morning" }],
        languageTag: "en",
        signal: signal(),
      });

      expect(networkFetch).toHaveBeenCalledTimes(1);
      expect(netOut.provider).toBe("demo-fixture");
      expect(netOut.model).toBe("fixture-v1");
      expect(netOut.text.length).toBeGreaterThan(0);

      const timeoutFetch = vi.fn<typeof fetch>(async () => {
        throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
      });
      const timeoutProvider = createOpenRouterChatProvider({
        apiKey: API_KEY,
        fetch: timeoutFetch,
        demoFallback: true,
      });

      const timeoutOut = await timeoutProvider.chat({
        messages: [{ role: "user", content: "Mild headache since morning" }],
        languageTag: "en",
        signal: signal(),
      });

      expect(timeoutFetch).toHaveBeenCalledTimes(1);
      expect(timeoutOut.provider).toBe("demo-fixture");
      expect(timeoutOut.model).toBe("fixture-v1");
    });

    it("tries OpenRouter first when DEMO_MODE=true and demoFallback is unset, falling back on 502", async () => {
      process.env.DEMO_MODE = "true";
      process.env.SANCHO_OPENROUTER_MODEL = "meta/muse-ember-1.1:free";

      const liveFetch = jsonStubFetch({ choices: [{ message: { content: "Live reply." } }] });
      const liveProvider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch: liveFetch.fetch });
      const liveOut = await liveProvider.chat({
        messages: [{ role: "user", content: "Mild cough" }],
        signal: signal(),
      });
      expect(liveFetch.calls).toHaveLength(1);
      expect(liveOut).toEqual({
        provider: "openrouter",
        model: "meta/muse-ember-1.1:free",
        text: "Live reply.",
      });

      const badGatewayFetch = jsonStubFetch({ error: "bad gateway" }, 502);
      const fallbackProvider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch: badGatewayFetch.fetch });
      const fallbackOut = await fallbackProvider.chat({
        messages: [{ role: "user", content: "Mild cough" }],
        signal: signal(),
      });
      expect(badGatewayFetch.calls).toHaveLength(1);
      expect(fallbackOut.provider).toBe("demo-fixture");
      expect(fallbackOut.model).toBe("fixture-v1");
    });

    it("still throws ProviderHttpError on 400 or 401 even when demoFallback is true", async () => {
      const badReq = jsonStubFetch({ error: "bad request" }, 400);
      const badReqProvider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch: badReq.fetch, demoFallback: true });
      await expect(
        badReqProvider.chat({ messages: [{ role: "user", content: "Mild cough" }], signal: signal() }),
      ).rejects.toMatchObject({ status: 400 });

      const unauth = jsonStubFetch({ error: "unauthorized" }, 401);
      const unauthProvider = createOpenRouterChatProvider({ apiKey: API_KEY, fetch: unauth.fetch, demoFallback: true });
      await expect(
        unauthProvider.chat({ messages: [{ role: "user", content: "Mild cough" }], signal: signal() }),
      ).rejects.toMatchObject({ status: 401 });
    });
  });
});

describe("createOpenRouterProviderSet", () => {
  it("returns undefined when apiKey is missing or blank, and wires chat when present", () => {
    const { fetch } = jsonStubFetch({ choices: [{ message: { content: "Hello." } }] });
    expect(createOpenRouterProviderSet({ apiKey: "   ", fetch })).toBeUndefined();
    const set = createOpenRouterProviderSet({ apiKey: API_KEY, fetch });
    expect(set).toBeDefined();
    expect(set?.chat).toBeDefined();
  });
});
