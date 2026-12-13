import { describe, expect, it, vi } from "vitest";
import { createSubqChatProvider, createSubqProviderSet } from "../src/providers/subq.js";
import { ProviderHttpError } from "../src/providers/timeout.js";

const signal = () => new AbortController().signal;

function stubFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
  }) as unknown as typeof fetch;
  return { fetch: fetchFn, calls };
}

describe("SubQ chat provider", () => {
  it("posts OpenAI-compatible chat without temperature, with low reasoning effort", async () => {
    const { fetch, calls } = stubFetch(200, { choices: [{ message: { content: "  Since when exactly?  " } }] });
    const provider = createSubqChatProvider({ apiKey: "test-key", fetch });
    const out = await provider.chat({
      messages: [{ role: "user", content: "I have had fever since yesterday" }],
      languageTag: "en",
      signal: signal(),
    });
    expect(out).toEqual({ provider: "subq", model: "subq-savant-1.4", text: "Since when exactly?" });
    expect(calls[0]?.url).toBe("https://api.subq.ai/v1/chat/completions");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer test-key");
    const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    expect(body.model).toBe("subq-savant-1.4");
    expect(body.temperature).toBeUndefined();
    expect(body.reasoning_effort).toBe("low");
    expect(body.max_tokens).toBe(1536);
    const messages = body.messages as Array<{ role: string; content: string }>;
    expect(messages[0]?.content).toContain("Never diagnose");
    expect(messages[0]?.content).toContain("Reply in English using Latin script.");
  });

  it("throws ProviderHttpError on non-2xx and on empty content", async () => {
    const failing = stubFetch(401, { error: "nope" });
    const provider = createSubqChatProvider({ apiKey: "k", fetch: failing.fetch });
    await expect(
      provider.chat({ messages: [{ role: "user", content: "hello" }], languageTag: "en", signal: signal() }),
    ).rejects.toBeInstanceOf(ProviderHttpError);

    const empty = stubFetch(200, { choices: [{ message: { content: "   " } }] });
    const provider2 = createSubqChatProvider({ apiKey: "k", fetch: empty.fetch });
    await expect(
      provider2.chat({ messages: [{ role: "user", content: "hello" }], languageTag: "en", signal: signal() }),
    ).rejects.toBeInstanceOf(ProviderHttpError);
  });

  it("provider set is undefined without a key (previous providers stay in charge)", () => {
    expect(createSubqProviderSet({ env: {}, fetch: fetch })).toBeUndefined();
    expect(createSubqProviderSet({ env: { SUBQ_API_KEY: "k" }, fetch: fetch })?.chat).toBeDefined();
  });
});
