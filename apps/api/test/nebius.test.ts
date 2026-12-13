import { bundledRegistry, createConsentId } from "@sancho/core";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type AppDeps } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { ApiError } from "../src/errors.js";
import type { PlatformAuditEvent } from "../src/audit/platform-audit.js";
import { createProviders } from "../src/providers/factory.js";
import {
  NEBIUS_CHAT,
  createNebiusChatProvider,
  createNebiusProviderSet,
  nebiusModelFromEnv,
} from "../src/providers/nebius.js";
import { ProviderHttpError } from "../src/providers/timeout.js";
import { executeChatWithDemoRecovery, registerProviderRoutes } from "../src/routes/providers.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value is synthetic. No real patient data, no real provider keys.
const API_KEY = "synthetic-nebius-token-0123456789";

function signal(): AbortSignal {
  return new AbortController().signal;
}

interface CapturedRequest {
  readonly url: string;
  readonly init: RequestInit;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function jsonStubFetch(
  body: unknown,
  status = 200,
): { readonly fetch: typeof fetch; readonly calls: CapturedRequest[] } {
  const calls: CapturedRequest[] = [];
  const stub = async (url: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), init: init ?? {} });
    return jsonResponse(body, status);
  };
  return { fetch: stub as typeof fetch, calls };
}

/** Routes by URL so factory-precedence tests can see which chat provider answered. */
function routedFetch(calls: CapturedRequest[]): typeof fetch {
  const stub = async (url: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const target = String(url);
    calls.push({ url: target, init: init ?? {} });
    if (target.includes("api.tokenfactory.nebius.com")) {
      return jsonResponse({ choices: [{ message: { content: "nebius reply" } }] });
    }
    if (target.includes("openrouter.ai")) {
      return jsonResponse({ choices: [{ message: { content: "openrouter reply" } }] });
    }
    if (target.includes("generativelanguage.googleapis.com")) {
      return jsonResponse({ candidates: [{ content: { parts: [{ text: "gemini reply" }] } }] });
    }
    return jsonResponse({ error: "unrouted synthetic url" }, 404);
  };
  return stub as typeof fetch;
}

const savedEnv = {
  SANCHO_NEBIUS_MODEL: process.env.SANCHO_NEBIUS_MODEL,
  SANCHO_OPENROUTER_MODEL: process.env.SANCHO_OPENROUTER_MODEL,
};

beforeEach(() => {
  delete process.env.SANCHO_NEBIUS_MODEL;
  delete process.env.SANCHO_OPENROUTER_MODEL;
});

afterEach(() => {
  for (const key of ["SANCHO_NEBIUS_MODEL", "SANCHO_OPENROUTER_MODEL"] as const) {
    const saved = savedEnv[key];
    if (saved === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = saved;
    }
  }
});

describe("nebiusModelFromEnv", () => {
  it("uses SANCHO_NEBIUS_MODEL when set and falls back to the default model", () => {
    expect(nebiusModelFromEnv({})).toBe(NEBIUS_CHAT.model);
    expect(nebiusModelFromEnv({ SANCHO_NEBIUS_MODEL: "   " })).toBe(NEBIUS_CHAT.model);
    expect(nebiusModelFromEnv({ SANCHO_NEBIUS_MODEL: " meta-llama/Meta-Llama-3.1-70B-Instruct " })).toBe(
      "meta-llama/Meta-Llama-3.1-70B-Instruct",
    );
  });
});

describe("createNebiusChatProvider", () => {
  it("posts an OpenAI-compatible request to the verified endpoint with the default model and max_tokens 1536", async () => {
    const { fetch, calls } = jsonStubFetch({ choices: [{ message: { content: "  Live reply  " } }] });
    const provider = createNebiusChatProvider({ apiKey: API_KEY, fetch });
    const controller = new AbortController();

    const out = await provider.chat({
      messages: [{ role: "user", content: "I have had fever since yesterday" }],
      languageTag: "en",
      signal: controller.signal,
    });

    expect(out).toEqual({ provider: "nebius", model: NEBIUS_CHAT.model, text: "Live reply" });
    expect(NEBIUS_CHAT.baseUrl).toBe("https://api.tokenfactory.nebius.com/v1/chat/completions");
    expect(calls).toHaveLength(1);
    const req = calls[0];
    expect(req).toBeDefined();
    if (!req) return;
    expect(req.url).toBe(NEBIUS_CHAT.baseUrl);
    expect(req.url).not.toContain(API_KEY);
    expect(req.init.method).toBe("POST");
    expect(req.init.signal).toBe(controller.signal);
    expect(new Headers(req.init.headers).get("authorization")).toBe(`Bearer ${API_KEY}`);

    const body = JSON.parse(String(req.init.body)) as {
      model: string;
      max_tokens: number;
      stream: boolean;
      temperature: number;
      messages: Array<{ role: string; content: string }>;
    };
    expect(String(req.init.body)).not.toContain(API_KEY);
    expect(body.model).toBe("meta-llama/Meta-Llama-3.1-70B-Instruct");
    expect(body.max_tokens).toBe(1536);
    expect(body.stream).toBe(false);
    expect(body.temperature).toBe(0.3);
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0]?.role).toBe("system");
    expect(body.messages[0]?.content).toContain("Never diagnose");
    expect(body.messages[1]).toEqual({ role: "user", content: "I have had fever since yesterday" });
  });

  it("honours a model override and normalises a bare /v1 base URL to the completions endpoint", async () => {
    const { fetch, calls } = jsonStubFetch({ choices: [{ message: { content: "Override reply." } }] });
    const provider = createNebiusChatProvider({
      apiKey: API_KEY,
      fetch,
      model: "custom/model-1",
      baseUrl: "https://api.tokenfactory.nebius.com/v1/",
    });

    const out = await provider.chat({
      messages: [{ role: "user", content: "Mild cough" }],
      signal: signal(),
    });

    expect(out.model).toBe("custom/model-1");
    expect(calls[0]?.url).toBe("https://api.tokenfactory.nebius.com/v1/chat/completions");
    const body = JSON.parse(String(calls[0]?.init.body)) as { model: string };
    expect(body.model).toBe("custom/model-1");
  });

  it("uses SANCHO_NEBIUS_MODEL from the environment when no model option is given", async () => {
    process.env.SANCHO_NEBIUS_MODEL = "env/model-2";
    const { fetch, calls } = jsonStubFetch({ choices: [{ message: { content: "Env reply." } }] });
    const provider = createNebiusChatProvider({ apiKey: API_KEY, fetch });

    const out = await provider.chat({ messages: [{ role: "user", content: "Mild cough" }], signal: signal() });

    expect(out.model).toBe("env/model-2");
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ model: "env/model-2" });
  });

  it("does not prepend a system prompt when the caller already provides one", async () => {
    const { fetch, calls } = jsonStubFetch({ choices: [{ message: { content: "Noted." } }] });
    const provider = createNebiusChatProvider({ apiKey: API_KEY, fetch });

    await provider.chat({
      messages: [
        { role: "system", content: "Caller-supplied system prompt." },
        { role: "user", content: "I have a cough" },
      ],
      signal: signal(),
    });

    const body = JSON.parse(String(calls[0]?.init.body)) as { messages: unknown[] };
    expect(body.messages).toEqual([
      { role: "system", content: "Caller-supplied system prompt." },
      { role: "user", content: "I have a cough" },
    ]);
  });

  it("enforces the 1536 max_tokens floor and preserves larger values", async () => {
    const { fetch, calls } = jsonStubFetch({ choices: [{ message: { content: "Reply." } }] });
    const provider = createNebiusChatProvider({ apiKey: API_KEY, fetch });

    await provider.chat({ messages: [{ role: "user", content: "I feel dizzy" }], maxTokens: 256, signal: signal() });
    await provider.chat({ messages: [{ role: "user", content: "I feel dizzy" }], maxTokens: 2048, signal: signal() });

    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ max_tokens: 1536 });
    expect(JSON.parse(String(calls[1]?.init.body))).toMatchObject({ max_tokens: 2048 });
  });

  it.each([
    { content: "   " },
    { content: null },
  ])("throws ProviderHttpError(502) on empty content: $content", async ({ content }) => {
    const { fetch } = jsonStubFetch({ choices: [{ message: { content } }] });
    const provider = createNebiusChatProvider({ apiKey: API_KEY, fetch });

    await expect(
      provider.chat({ messages: [{ role: "user", content: "Fever since yesterday" }], signal: signal() }),
    ).rejects.toBeInstanceOf(ProviderHttpError);
    await expect(
      provider.chat({ messages: [{ role: "user", content: "Fever since yesterday" }], signal: signal() }),
    ).rejects.toMatchObject({ status: 502 });
  });

  it.each([429, 500, 502, 503])("throws ProviderHttpError(%i) on a non-2xx answer", async (status) => {
    const { fetch } = jsonStubFetch({ error: "upstream error" }, status);
    const provider = createNebiusChatProvider({ apiKey: API_KEY, fetch });

    await expect(
      provider.chat({ messages: [{ role: "user", content: "Mild headache" }], signal: signal() }),
    ).rejects.toMatchObject({ status });
  });

  it("throws ProviderHttpError(502) when a 200 answer is not JSON", async () => {
    const provider = createNebiusChatProvider({
      apiKey: API_KEY,
      fetch: (async () => new Response("not-json", { status: 200 })) as typeof fetch,
    });

    await expect(
      provider.chat({ messages: [{ role: "user", content: "Mild cough" }], signal: signal() }),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("returns immediate 112 guidance without calling fetch for chest pain", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const provider = createNebiusChatProvider({ apiKey: API_KEY, fetch: fetchSpy });

    const out = await provider.chat({
      messages: [{ role: "user", content: "I have severe chest pain" }],
      languageTag: "en",
      signal: signal(),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(out.provider).toBe("deterministic-safety");
    expect(out.text).toContain("112");
  });
});

describe("createNebiusProviderSet", () => {
  it("returns undefined when the key is blank and wires chat when present", () => {
    const { fetch } = jsonStubFetch({ choices: [{ message: { content: "Hello." } }] });
    expect(createNebiusProviderSet({ apiKey: "   ", fetch })).toBeUndefined();
    expect(createNebiusProviderSet({ apiKey: "", fetch })).toBeUndefined();
    const set = createNebiusProviderSet({ apiKey: API_KEY, fetch });
    expect(set?.chat).toBeDefined();
  });
});

describe("factory chat precedence", () => {
  it("demo mode: Nebius wins over OpenRouter when its key is set", async () => {
    const calls: CapturedRequest[] = [];
    const result = createProviders({
      demoMode: true,
      nebiusKey: API_KEY,
      openrouterKey: "synthetic-openrouter-key",
      fetch: routedFetch(calls),
    });

    const out = await result.providers?.chat?.chat({
      messages: [{ role: "user", content: "I feel dizzy" }],
      signal: signal(),
    });

    expect(out?.provider).toBe("nebius");
    expect(out?.text).toBe("nebius reply");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("api.tokenfactory.nebius.com");
  });

  it("demo mode: without a Nebius key the previous OpenRouter behaviour is unchanged", async () => {
    const calls: CapturedRequest[] = [];
    const result = createProviders({
      demoMode: true,
      openrouterKey: "synthetic-openrouter-key",
      fetch: routedFetch(calls),
    });

    const out = await result.providers?.chat?.chat({
      messages: [{ role: "user", content: "I feel dizzy" }],
      signal: signal(),
    });

    expect(out?.provider).toBe("openrouter");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("openrouter.ai");
  });

  it("demo mode: without any live chat key the scripted demo chat is unchanged and calls no fetch", async () => {
    const calls: CapturedRequest[] = [];
    const result = createProviders({ demoMode: true, fetch: routedFetch(calls) });

    const out = await result.providers?.chat?.chat({
      messages: [{ role: "user", content: "Headache since morning" }],
      signal: signal(),
    });

    expect(out?.provider).toBe("demo-fixture");
    expect(out?.text).toContain("When did this start");
    expect(calls).toHaveLength(0);
  });

  it("live gemini mode: Gemini still wins over Nebius/OpenRouter for chat (documented precedence)", async () => {
    const calls: CapturedRequest[] = [];
    const result = createProviders({
      demoMode: false,
      providerMode: "gemini",
      geminiKey: "synthetic-gemini-key",
      nebiusKey: API_KEY,
      openrouterKey: "synthetic-openrouter-key",
      fetch: routedFetch(calls),
    });

    const out = await result.providers?.chat?.chat({
      messages: [{ role: "user", content: "bukhar hai" }],
      signal: signal(),
    });

    expect(out?.provider).toBe("gemini");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("generativelanguage.googleapis.com");
  });

  it("live sarvam mode without Gemini: the Nebius slice provides chat", async () => {
    const calls: CapturedRequest[] = [];
    const result = createProviders({
      demoMode: false,
      providerMode: "sarvam",
      sarvamKey: "synthetic-sarvam-key",
      nebiusKey: API_KEY,
      fetch: routedFetch(calls),
    });

    const out = await result.providers?.chat?.chat({
      messages: [{ role: "user", content: "I feel dizzy" }],
      signal: signal(),
    });

    expect(out?.provider).toBe("nebius");
    expect(calls[0]?.url).toContain("api.tokenfactory.nebius.com");
  });

  it("live sarvam mode with a Sarvam key keeps Sarvam primary and Gemini chat (previous behaviour)", async () => {
    const calls: CapturedRequest[] = [];
    const result = createProviders({
      demoMode: false,
      providerMode: "sarvam",
      sarvamKey: "synthetic-sarvam-key",
      geminiKey: "synthetic-gemini-key",
      nebiusKey: API_KEY,
      fetch: routedFetch(calls),
    });

    const out = await result.providers?.chat?.chat({
      messages: [{ role: "user", content: "bukhar hai" }],
      signal: signal(),
    });

    expect(out?.provider).toBe("gemini");
  });
});

describe("executeChatWithDemoRecovery", () => {
  it("live mode: a throwing provider propagates typed after exactly one attempt (no retry, no fallback)", async () => {
    const attempt = vi.fn(async () => {
      throw new ApiError("provider_error");
    });
    const fallback = vi.fn(async () => "demo");
    const onFirstFailure = vi.fn(async () => undefined);

    await expect(
      executeChatWithDemoRecovery({ demoMode: false, attempt, fallback, onFirstFailure, retryDelayMs: 0 }),
    ).rejects.toMatchObject({ code: "provider_error" });
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
    expect(onFirstFailure).not.toHaveBeenCalled();
  });

  it("demo mode: flaky-then-ok returns the real reply with exactly two attempts and one first-failure callback", async () => {
    let attempts = 0;
    const onFirstFailure = vi.fn(
      async (_error: unknown): Promise<void> => undefined,
    );
    const result = await executeChatWithDemoRecovery({
      demoMode: true,
      attempt: async () => {
        attempts += 1;
        if (attempts === 1) throw new ApiError("provider_error");
        return "live reply";
      },
      fallback: async () => "demo reply",
      onFirstFailure,
      retryDelayMs: 0,
    });

    expect(result).toEqual({ output: "live reply", retries: 1, fallbackDemo: false });
    expect(attempts).toBe(2);
    expect(onFirstFailure).toHaveBeenCalledTimes(1);
  });

  it("demo mode: double failure falls back to the scripted demo output after exactly two attempts", async () => {
    const attempt = vi.fn(async () => {
      throw new ApiError("provider_error");
    });
    const fallback = vi.fn(async () => "demo reply");

    const result = await executeChatWithDemoRecovery({
      demoMode: true,
      attempt,
      fallback,
      retryDelayMs: 0,
    });

    expect(result).toEqual({ output: "demo reply", retries: 1, fallbackDemo: true });
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("demo mode: first-try success performs no retry and no fallback", async () => {
    const attempt = vi.fn(async () => "live reply");
    const fallback = vi.fn(async () => "demo reply");

    const result = await executeChatWithDemoRecovery({
      demoMode: true,
      attempt,
      fallback,
      retryDelayMs: 0,
    });

    expect(result).toEqual({ output: "live reply", retries: 0, fallbackDemo: false });
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
  });
});

function demoChatHarness(deps: AppDeps & { readonly fetch: typeof fetch }) {
  const store = new MemoryCaseStore();
  const logs: string[] = [];
  const platform: PlatformAuditEvent[] = [];
  const app = createApp(
    { demoMode: true, demoAutoConsent: true },
    {
      store,
      logSink: (line) => logs.push(line),
      platformAudit: (event) => {
        platform.push(event);
      },
      ...deps,
    },
  );
  return { app, store, logs, platform };
}

async function postDemoChat(app: ReturnType<typeof createApp>): Promise<Response> {
  return await app.request("/v1/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      consentId: createConsentId(),
      languageTag: "en",
      messages: [{ role: "user", content: "I have mild fever since last night" }],
    }),
  });
}

describe("/v1/chat demo-mode recovery over HTTP", () => {
  it("flaky Nebius (502 then 200) returns the real 200 reply after exactly two attempts", async () => {
    let nebiusCalls = 0;
    const fetchStub = (async (url: Parameters<typeof fetch>[0]) => {
      expect(String(url)).toContain("api.tokenfactory.nebius.com");
      nebiusCalls += 1;
      if (nebiusCalls === 1) return jsonResponse({ error: "bad gateway" }, 502);
      return jsonResponse({ choices: [{ message: { content: "Nebius live reply" } }] });
    }) as typeof fetch;
    const harness = demoChatHarness({ fetch: fetchStub, nebiusKey: API_KEY });

    const response = await postDemoChat(harness.app);

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result: { text: string };
      provenance: { provider: string; model: string };
    };
    expect(body.result.text).toBe("Nebius live reply");
    expect(body.provenance).toMatchObject({ provider: "nebius", model: NEBIUS_CHAT.model });
    expect(nebiusCalls).toBe(2);
    // First failure audited once; invoked emitted exactly once on the recovered success.
    expect(harness.platform.map((event) => event.action)).toEqual(["chat_failed", "chat_invoked"]);
  });

  it("double-failing Nebius in demo mode returns the scripted demo 200 with demo provenance", async () => {
    let nebiusCalls = 0;
    const fetchStub = (async () => {
      nebiusCalls += 1;
      return jsonResponse({ error: "bad gateway" }, 502);
    }) as typeof fetch;
    const harness = demoChatHarness({ fetch: fetchStub, nebiusKey: API_KEY });

    const response = await postDemoChat(harness.app);

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result: { text: string };
      provenance: { provider: string; model: string };
    };
    expect(body.result.text).toContain("fever or dizziness");
    expect(body.provenance).toMatchObject({ provider: "demo-fixture", model: "fixture-v1" });
    expect(nebiusCalls).toBe(2);
    expect(harness.platform.map((event) => event.action)).toEqual(["chat_failed", "chat_invoked"]);
    expect(harness.platform[1]?.metadata).toEqual({ provider_configured: false, success: true });
  });

  it("flaky OpenRouter (Nebius key absent) also gets the single same-provider retry in demo mode", async () => {
    let openrouterCalls = 0;
    const fetchStub = (async (url: Parameters<typeof fetch>[0]) => {
      expect(String(url)).toContain("openrouter.ai");
      openrouterCalls += 1;
      if (openrouterCalls === 1) return jsonResponse({ error: "bad gateway" }, 502);
      return jsonResponse({ choices: [{ message: { content: "OpenRouter live reply" } }] });
    }) as typeof fetch;
    const harness = demoChatHarness({ fetch: fetchStub, openrouterKey: "synthetic-openrouter-key" });

    const response = await postDemoChat(harness.app);

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result: { text: string };
      provenance: { provider: string };
    };
    expect(body.result.text).toBe("OpenRouter live reply");
    expect(body.provenance.provider).toBe("openrouter");
    expect(openrouterCalls).toBe(2);
  });

  it("non-demo unaffected: double failure in live mode is covered by the typed helper path (no retry, no scripted fallback)", async () => {
    // The live HTTP chat path is guard-degraded to the scripted provider before
    // any provider call today (all bundled packs are machine drafts; see
    // chat-guardrail.test.ts), so the live typed-502 behaviour is asserted at
    // the executeChatWithDemoRecovery boundary above: one attempt, typed throw.
    const attempt = vi.fn(async () => {
      throw new ApiError("provider_error");
    });
    await expect(
      executeChatWithDemoRecovery({
        demoMode: false,
        attempt,
        fallback: async () => "must not be used in live mode",
        retryDelayMs: 0,
      }),
    ).rejects.toMatchObject({ code: "provider_error" });
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});

describe("/v1/chat demo fallback detail flags (direct route wiring)", () => {
  it("sets fallbackDemo and chatRetry on the detail handed to the logger, with no message content", async () => {
    let attempts = 0;
    const chat = {
      async chat() {
        attempts += 1;
        throw new ProviderHttpError(502);
      },
    };
    const logs: Record<string, unknown>[] = [];
    const platform: PlatformAuditEvent[] = [];
    const app = new Hono();
    registerProviderRoutes(app, {
      store: new MemoryCaseStore(),
      providers: { chat },
      registry: bundledRegistry,
      rateLimit: () => true,
      logger: {
        log(entry) {
          logs.push(entry as unknown as Record<string, unknown>);
        },
      },
      demoMode: true,
      demoAutoConsent: true,
      tenantDemoMode: true,
      auth: { jwtSecret: "", jwtIssuer: "sancho" },
      platformAudit: (event) => {
        platform.push(event);
      },
    });
    app.onError((error, c) =>
      c.json({ error: { code: error instanceof ApiError ? error.code : "internal_error" } }, 500),
    );

    const response = await app.request("/v1/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        consentId: createConsentId(),
        languageTag: "en",
        messages: [{ role: "user", content: "Headache since morning" }],
      }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result: { text: string };
      provenance: { provider: string; model: string };
    };
    expect(body.provenance).toMatchObject({ provider: "demo-fixture", model: "fixture-v1" });
    expect(attempts).toBe(2);
    expect(platform.map((event) => event.action)).toEqual(["chat_failed", "chat_invoked"]);
    const chatLog = logs.find((entry) => entry.route === "/v1/chat");
    expect(chatLog).toMatchObject({ status: 200, fallbackDemo: true, chatRetry: 1 });
    expect(JSON.stringify(chatLog)).not.toContain("Headache");
  });
});

describe("Nebius config presence", () => {
  it("defaults the model and reports the token present only when non-blank, without storing it", () => {
    expect(loadConfig({ DEMO_MODE: "true" })).toMatchObject({
      nebiusKeyPresent: false,
      nebiusModel: "meta-llama/Meta-Llama-3.1-70B-Instruct",
    });
    expect(loadConfig({ DEMO_MODE: "true", NEBIUS_API_TOKEN: "   " }).nebiusKeyPresent).toBe(false);
    expect(loadConfig({ DEMO_MODE: "true", SANCHO_NEBIUS_MODEL: "  " }).nebiusModel).toBe(
      "meta-llama/Meta-Llama-3.1-70B-Instruct",
    );

    const token = "synthetic-nebius-token-0123456789";
    const config = loadConfig({
      DEMO_MODE: "true",
      NEBIUS_API_TOKEN: token,
      SANCHO_NEBIUS_MODEL: " custom/model ",
    });
    expect(config.nebiusKeyPresent).toBe(true);
    expect(config.nebiusModel).toBe("custom/model");
    expect(JSON.stringify(config)).not.toContain(token);
  });

  it("leaves the demoAutoConsent interplay untouched", () => {
    expect(() =>
      loadConfig({ SANCHO_DEMO_AUTO_CONSENT: "true", NEBIUS_API_TOKEN: "synthetic-token" }),
    ).toThrow(/SANCHO_DEMO_AUTO_CONSENT/);
    expect(
      loadConfig({
        DEMO_MODE: "true",
        SANCHO_DEMO_AUTO_CONSENT: "true",
        NEBIUS_API_TOKEN: "synthetic-token",
      }),
    ).toMatchObject({ demoMode: true, demoAutoConsent: true, nebiusKeyPresent: true });
  });
});
