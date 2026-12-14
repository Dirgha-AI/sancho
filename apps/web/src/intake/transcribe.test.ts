import { describe, expect, it, vi } from "vitest";
import { asrConfidenceOf, transcribeAnswer, transcribeAnswerStream, type AsrStreamClientEvent } from "./transcribe";

// Every value is synthetic. No network is touched: fetch is stubbed.
const CONSENT = "10000000-0000-4000-8000-000000000001";
const signal = () => new AbortController().signal;
const provenance = {
  provider: "demo-fixture",
  model: "fixture-v1",
  language: "en",
  consentId: CONSENT,
  timestamp: "2026-11-18T10:00:00.000Z",
  retentionNote: "synthetic",
};

describe("asrConfidenceOf (X10)", () => {
  it("uses the worst segment score when segments exist", () => {
    expect(
      asrConfidenceOf({
        transcript: "x",
        segments: [
          { text: "a", confidence: 0.9 },
          { text: "b", confidence: 0.8 },
          { text: "c", confidence: 0.95 },
        ],
      }),
    ).toBe(0.8);
  });

  it("a segment without a score makes the aggregate unknown, never high", () => {
    expect(
      asrConfidenceOf({
        transcript: "x",
        confidence: 0.95,
        segments: [
          { text: "a", confidence: 0.9 },
          { text: "b", confidence: null },
        ],
      }),
    ).toBeNull();
  });

  it("falls back to the provider aggregate, then to null", () => {
    expect(asrConfidenceOf({ transcript: "x", confidence: 0.42 })).toBe(0.42);
    expect(asrConfidenceOf({ transcript: "x", confidence: null })).toBeNull();
    expect(asrConfidenceOf({ transcript: "x" })).toBeNull();
  });
});

describe("transcribeAnswer confidence passthrough (X10)", () => {
  it("returns confidence/language/segments from the batch response", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(
        JSON.stringify({
          result: {
            transcript: "hello world",
            confidence: 0.8,
            languageTag: "en",
            segments: [{ text: "hello", startMs: 0, endMs: 400, confidence: 0.8 }],
          },
          provenance,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const outcome = await transcribeAnswer({
      consentId: CONSENT,
      languageTag: "en",
      audio: new Uint8Array([1]),
      signal: signal(),
      fetch: fetchFn as unknown as typeof fetch,
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.confidence).toBe(0.8);
      expect(asrConfidenceOf(outcome.value)).toBe(0.8);
    }
  });
});

describe("transcribeAnswerStream (X10)", () => {
  const ndjson = [
    JSON.stringify({ type: "interim", text: "hello", confidence: null }),
    JSON.stringify({ type: "final", text: "hello world", confidence: 0.8, utteranceIndex: 0 }),
    JSON.stringify({ type: "result", result: { transcript: "hello world", confidence: 0.8 }, provenance }),
    "",
  ].join("\n");

  it("reports interim/final events and resolves with the validated terminal result", async () => {
    const events: AsrStreamClientEvent[] = [];
    const fetchFn = vi.fn(async (..._args: unknown[]) =>
      new Response(ndjson, { status: 200, headers: { "content-type": "application/x-ndjson" } }),
    );
    const outcome = await transcribeAnswerStream(
      { consentId: CONSENT, languageTag: "en", audio: new Uint8Array([1]), signal: signal(), fetch: fetchFn as unknown as typeof fetch },
      (event) => events.push(event),
    );
    expect(events.map((event) => event.kind)).toEqual(["interim", "final"]);
    expect(events[1]?.confidence).toBe(0.8);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.transcript).toBe("hello world");
      expect(asrConfidenceOf(outcome.value)).toBe(0.8);
      expect(outcome.provenance.provider).toBe("demo-fixture");
    }
    const init = (fetchFn.mock.calls[0]?.[1] as RequestInit | undefined) ?? {};
    expect(String(fetchFn.mock.calls[0]?.[0] ?? "")).toContain("/v1/asr/stream");
    expect(init.method).toBe("POST");
  });

  it("an error line resolves as failed, never as a transcript", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(`${JSON.stringify({ type: "error", error: { code: "provider_error" } })}\n`, { status: 200 }),
    );
    const outcome = await transcribeAnswerStream({
      consentId: CONSENT,
      languageTag: "en",
      audio: new Uint8Array([1]),
      signal: signal(),
      fetch: fetchFn as unknown as typeof fetch,
    });
    expect(outcome).toEqual({ ok: false, reason: "failed" });
  });

  it("HTTP failures map like the batch client (403 consent, 503 unavailable)", async () => {
    const consentFetch = vi.fn(async () => new Response("{}", { status: 403 }));
    expect(
      await transcribeAnswerStream({
        consentId: CONSENT,
        languageTag: "en",
        audio: new Uint8Array([1]),
        signal: signal(),
        fetch: consentFetch as unknown as typeof fetch,
      }),
    ).toEqual({ ok: false, reason: "consent" });
    const unavailableFetch = vi.fn(async () => new Response("{}", { status: 503 }));
    expect(
      await transcribeAnswerStream({
        consentId: CONSENT,
        languageTag: "en",
        audio: new Uint8Array([1]),
        signal: signal(),
        fetch: unavailableFetch as unknown as typeof fetch,
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
});
