import { afterEach, describe, expect, it } from "vitest";
import {
  FACTORY_SLICE_ORDER,
  PROVIDER_SLICE_ROUTES,
  createProviders,
  providerPrecedenceFor,
} from "../src/providers/factory.js";

// Every key and reply here is synthetic. No network is touched: the fetch
// stub answers per host with that provider's documented response shape.
const signal = () => new AbortController().signal;

function hostFetch(seen: string[]): typeof fetch {
  return (async (url: Parameters<typeof fetch>[0]) => {
    const u = String(url);
    seen.push(u);
    if (u.includes("generativelanguage.googleapis.com")) {
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: "When did it start?" }] } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: "When did it start?" } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

const savedSubq = process.env.SUBQ_API_KEY;
afterEach(() => {
  if (savedSubq === undefined) delete process.env.SUBQ_API_KEY;
  else process.env.SUBQ_API_KEY = savedSubq;
});

describe("factory precedence table (X11)", () => {
  it("keeps current chat winners: gemini last in live branches, subq last in demo", () => {
    expect(providerPrecedenceFor("demo", "chat")).toEqual(["demo-chat", "openrouter-chat", "nebius-chat", "subq-chat"]);
    for (const branch of ["gemini", "wisprflow", "whisper", "sarvam", "sarvam-fallback"] as const) {
      const chat = providerPrecedenceFor(branch, "chat");
      expect(chat[chat.length - 1]).toBe("gemini");
    }
  });

  it("keeps sarvam primary for its routes and sancho-speech last for asr/tts", () => {
    const sarvamAsr = providerPrecedenceFor("sarvam", "asr");
    expect(sarvamAsr).toContain("sarvam");
    expect(sarvamAsr[sarvamAsr.length - 1]).toBe("sancho-speech");
    const sarvamTts = providerPrecedenceFor("sarvam", "tts");
    expect(sarvamTts[sarvamTts.length - 1]).toBe("sancho-speech");
    expect(providerPrecedenceFor("demo", "tts")[providerPrecedenceFor("demo", "tts").length - 1]).toBe(
      "sancho-speech",
    );
  });

  it("every slice in every branch order has a route list, with no duplicates", () => {
    for (const order of Object.values(FACTORY_SLICE_ORDER)) {
      expect(new Set(order).size).toBe(order.length);
      for (const slice of order) {
        expect(PROVIDER_SLICE_ROUTES[slice].length).toBeGreaterThan(0);
      }
    }
  });

  it("sarvam branch with a gemini key: chat answers as gemini, extract as sarvam", async () => {
    const seen: string[] = [];
    const result = createProviders({
      demoMode: false,
      providerMode: "sarvam",
      sarvamKey: "synthetic-sarvam-key",
      geminiKey: "synthetic-gemini-key",
      fetch: hostFetch(seen),
    });
    const chat = await result.providers?.chat?.chat({
      messages: [{ role: "user", content: "bukhar hai" }],
      signal: signal(),
    });
    expect(chat?.provider).toBe("gemini");
    expect(seen.some((u) => u.includes("generativelanguage.googleapis.com"))).toBe(true);
  });

  it("gemini branch: gemini chat wins over openrouter and nebius when all keys are set", async () => {
    const seen: string[] = [];
    const result = createProviders({
      demoMode: false,
      providerMode: "gemini",
      geminiKey: "synthetic-gemini-key",
      openrouterKey: "synthetic-openrouter-key",
      nebiusKey: "synthetic-nebius-key",
      fetch: hostFetch(seen),
    });
    const chat = await result.providers?.chat?.chat({
      messages: [{ role: "user", content: "headache since morning" }],
      signal: signal(),
    });
    expect(chat?.provider).toBe("gemini");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("generativelanguage.googleapis.com");
  });

  it("demo branch: subq wins chat when its env key is set, otherwise nebius", async () => {
    const seen: string[] = [];
    process.env.SUBQ_API_KEY = "synthetic-subq-key";
    const withSubq = createProviders({
      demoMode: true,
      openrouterKey: "synthetic-openrouter-key",
      nebiusKey: "synthetic-nebius-key",
      fetch: hostFetch(seen),
    });
    const subqChat = await withSubq.providers?.chat?.chat({
      messages: [{ role: "user", content: "headache since morning" }],
      signal: signal(),
    });
    expect(subqChat?.provider).toBe("subq");

    delete process.env.SUBQ_API_KEY;
    const withoutSubq = createProviders({
      demoMode: true,
      openrouterKey: "synthetic-openrouter-key",
      nebiusKey: "synthetic-nebius-key",
      fetch: hostFetch(seen),
    });
    const nebiusChat = await withoutSubq.providers?.chat?.chat({
      messages: [{ role: "user", content: "headache since morning" }],
      signal: signal(),
    });
    expect(nebiusChat?.provider).toBe("nebius");
  });
});
