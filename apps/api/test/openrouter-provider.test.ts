import { describe, expect, it, vi } from "vitest";
import { createOpenRouterChatProvider, openRouterModelFromEnv } from "../src/providers/openrouter.js";

// Regression (2026-12-13 live dry-run): substantive chat prompts returned 502
// from POST /v1/chat while trivial ones ("Hello") succeeded. Root cause: the
// reasoning model slug spends max_tokens on hidden thinking and returns empty
// content. The Nemotron provider already disables reasoning for this reason
// (see nemotron.ts); the OpenRouter provider must send the same guard.
describe("openrouter chat provider", () => {
  it("disables reasoning so reasoning models do not return empty content", async () => {
    const seen: { url?: string; body?: Record<string, unknown> } = {};
    const fetchSpy = vi.fn<typeof fetch>(async (url, init) => {
      seen.url = String(url);
      seen.body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "SYNTHETIC-REPLY" } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const provider = createOpenRouterChatProvider({ apiKey: "synthetic-key", fetch: fetchSpy });
    const out = await provider.chat({
      messages: [{ role: "user", content: "I have mild fever and cough. What should I do?" }],
      signal: new AbortController().signal,
    });

    expect(out).toEqual({ provider: "openrouter", model: expect.any(String), text: "SYNTHETIC-REPLY" });
    expect(seen.url).toContain("openrouter.ai/api/v1/chat/completions");
    expect(seen.body?.["reasoning"]).toEqual({ enabled: false });
    expect(seen.body?.["stream"]).toBe(false);
  });

  it("honours the SANCHO_OPENROUTER_MODEL env override for the request model", async () => {
    expect(openRouterModelFromEnv({ SANCHO_OPENROUTER_MODEL: " meta/muse-ember-1.1:free " })).toBe(
      "meta/muse-ember-1.1:free",
    );
    expect(openRouterModelFromEnv({})).toBeTruthy();

    const seen: { body?: Record<string, unknown> } = {};
    const fetchSpy = vi.fn<typeof fetch>(async (_url, init) => {
      seen.body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const provider = createOpenRouterChatProvider({
      apiKey: "synthetic-key",
      fetch: fetchSpy,
      model: openRouterModelFromEnv({ SANCHO_OPENROUTER_MODEL: "meta/muse-ember-1.1:free" }),
    });
    const out = await provider.chat({
      messages: [{ role: "user", content: "Hello" }],
      signal: new AbortController().signal,
    });
    expect(out.model).toBe("meta/muse-ember-1.1:free");
    expect(seen.body?.["model"]).toBe("meta/muse-ember-1.1:free");
  });

  it("throws a 502-shaped provider error on empty upstream content", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const provider = createOpenRouterChatProvider({ apiKey: "synthetic-key", fetch: fetchSpy });
    await expect(
      provider.chat({
        messages: [{ role: "user", content: "Hello" }],
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ status: 502 });
  });
});
