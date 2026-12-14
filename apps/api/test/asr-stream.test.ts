import { createCaseId, createConsentId, type CaseRecord } from "@sancho/core";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import {
  aggregateSegmentConfidence,
  confidenceFromAvgLogprob,
  extractMonoPcm16Wav,
  iterateAsrStream,
  normalizeConfidence,
  parseWhisperSegments,
  transcriptionFromFinals,
} from "../src/providers/asr-stream.js";
import { createDemoProviders, loadFixtures, type DemoFixtures } from "../src/providers/demo.js";
import { DEFAULT_FIXTURE_ROOT } from "../src/providers/factory.js";
import { createOpenRouterAsrProvider } from "../src/providers/openrouter-audio.js";
import {
  createSarvamProviders,
  sarvamRealtimeLanguageCode,
  sarvamRealtimeUrl,
  type SarvamSocketLike,
} from "../src/providers/sarvam.js";
import { ProviderHttpError } from "../src/providers/timeout.js";
import type { AsrProvider, AsrStreamEvent } from "../src/providers/types.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value is synthetic. No real patient data and no live provider call is made anywhere in this file.
const consentId = createConsentId();
const signal = () => new AbortController().signal;
const AUDIO = new Uint8Array([1, 2, 3, 4]);

async function collect(provider: AsrProvider, languageTag = "en", audio: Uint8Array = AUDIO, fixtureId?: string): Promise<AsrStreamEvent[]> {
  const events: AsrStreamEvent[] = [];
  for await (const event of iterateAsrStream(provider, {
    languageTag,
    consentId,
    signal: signal(),
    audio,
    ...(fixtureId === undefined ? {} : { fixtureId }),
  })) {
    events.push(event);
  }
  return events;
}

/** Builds a minimal PCM16 WAV (mono, 16 kHz, `samples` frames of one int16 value). */
function pcm16Wav(samples: number, sampleRate = 16000, channels = 1): Uint8Array {
  const dataBytes = samples * 2 * channels;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const writeText = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) bytes[offset + index] = text.charCodeAt(index);
  };
  writeText(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2 * channels, true);
  view.setUint16(32, 2 * channels, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let index = 0; index < samples; index += 1) {
    view.setInt16(44 + index * 2 * channels, 1000, true);
  }
  return bytes;
}

describe("ASR confidence helpers (X10)", () => {
  it("normalizes only finite in-range numbers, everything else is unknown", () => {
    expect(normalizeConfidence(0)).toBe(0);
    expect(normalizeConfidence(1)).toBe(1);
    expect(normalizeConfidence(0.5)).toBe(0.5);
    expect(normalizeConfidence(null)).toBeNull();
    expect(normalizeConfidence(undefined)).toBeNull();
    expect(normalizeConfidence(Number.NaN)).toBeNull();
    expect(normalizeConfidence(1.01)).toBeNull();
    expect(normalizeConfidence(-0.01)).toBeNull();
    expect(normalizeConfidence("0.9")).toBeNull();
  });

  it("derives segment confidence from Whisper avg_logprob as exp(mean logprob)", () => {
    expect(confidenceFromAvgLogprob(0)).toBe(1);
    expect(confidenceFromAvgLogprob(-0.1053605)).toBeCloseTo(0.9, 6);
    expect(confidenceFromAvgLogprob(-2.302585)).toBeCloseTo(0.1, 6);
    expect(confidenceFromAvgLogprob("high")).toBeNull();
    expect(confidenceFromAvgLogprob(undefined)).toBeNull();
  });

  it("aggregates the worst segment and refuses to average away a missing score", () => {
    const segment = (confidence: number | null) => ({ text: "x", confidence });
    expect(aggregateSegmentConfidence([segment(0.9), segment(0.8), segment(0.95)])).toBe(0.8);
    expect(aggregateSegmentConfidence([segment(0.9), segment(null)])).toBeNull();
    expect(aggregateSegmentConfidence([])).toBeNull();
  });

  it("parses verbose_json segments defensively (seconds to ms, bad items dropped)", () => {
    const segments = parseWhisperSegments([
      { text: " hello", start: 0, end: 0.5, avg_logprob: -0.1053605 },
      { text: "world", start: 0.5, end: 1.25, avg_logprob: -2.302585 },
      { noText: true },
      "junk",
    ]);
    expect(segments).toHaveLength(2);
    expect(segments?.[0]).toMatchObject({ text: " hello", startMs: 0, endMs: 500 });
    expect(segments?.[0]?.confidence).toBeCloseTo(0.9, 6);
    expect(segments?.[1]).toMatchObject({ text: "world", startMs: 500, endMs: 1250 });
    expect(parseWhisperSegments(undefined)).toBeUndefined();
    expect(parseWhisperSegments([{ noText: true }])).toBeUndefined();
  });

  it("extracts mono PCM16 from WAV and rejects anything Sarvam realtime cannot consume raw", () => {
    const mono = extractMonoPcm16Wav(pcm16Wav(1600));
    expect(mono?.sampleRate).toBe(16000);
    expect(mono?.pcm.length).toBe(3200);
    expect(extractMonoPcm16Wav(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2]))).toBeUndefined();
    expect(extractMonoPcm16Wav(pcm16Wav(100, 44100))).toBeUndefined();
  });
});

describe("iterateAsrStream batch fallback (X10)", () => {
  it("serves a batch-only provider as exactly one final event carrying its segments", async () => {
    const provider: AsrProvider = {
      async transcribe() {
        return {
          provider: "batchy",
          model: "batch-1",
          transcript: "hello world",
          languageTag: "en",
          segments: [
            { text: "hello", startMs: 0, endMs: 400, confidence: 0.9 },
            { text: "world", startMs: 400, endMs: 900, confidence: 0.8 },
          ],
          confidence: 0.8,
        };
      },
    };
    const events = await collect(provider);
    expect(events).toEqual([
      {
        provider: "batchy",
        model: "batch-1",
        kind: "final",
        text: "hello world",
        confidence: 0.8,
        languageTag: "en",
        segments: provider.transcribe ? (await provider.transcribe({ languageTag: "en", consentId, signal: signal(), audio: AUDIO })).segments : [],
      },
    ]);
    const finals = events.filter((event) => event.kind === "final");
    expect(transcriptionFromFinals(finals, { provider: "x", model: "y" })).toMatchObject({
      transcript: "hello world",
      confidence: 0.8,
      languageTag: "en",
    });
  });

  it("never invents interims or confidence for a bare batch provider", async () => {
    const provider: AsrProvider = {
      async transcribe() {
        return { provider: "bare", model: "b1", transcript: "words" };
      },
    };
    expect(await collect(provider)).toEqual([
      { provider: "bare", model: "b1", kind: "final", text: "words", confidence: null },
    ]);
  });
});

describe("demo fixture streaming (X10)", () => {
  const fixtures = loadFixtures(DEFAULT_FIXTURE_ROOT);

  it("yields word-prefix interims then the fixture final, with null confidence", async () => {
    const providers = createDemoProviders(fixtures);
    const events = await collect(providers.asr, "en", AUDIO, "asr-en-01");
    expect(events.length).toBeGreaterThan(2);
    expect(events[0]).toMatchObject({ kind: "interim", text: "Synthetic", confidence: null });
    const last = events[events.length - 1];
    expect(last).toMatchObject({
      kind: "final",
      text: "Synthetic patient: I take one test tablet each morning.",
      confidence: null,
      provider: "demo-fixture",
    });
    // Interims are strict prefixes of the final text.
    for (const event of events.slice(0, -1)) {
      expect(last?.text.startsWith(event.text)).toBe(true);
    }
  });

  it("batch demo ASR is unchanged when the fixture carries no score", async () => {
    const providers = createDemoProviders(fixtures);
    const out = await providers.asr.transcribe({ languageTag: "en", consentId, signal: signal(), audio: AUDIO, fixtureId: "asr-en-01" });
    expect(out).toEqual({ provider: "demo-fixture", model: "fixture-v1", transcript: "Synthetic patient: I take one test tablet each morning." });
  });
});

describe("OpenRouter verbose_json ASR (X10)", () => {
  it("returns segments, worst-segment confidence and a code-shaped language", async () => {
    const fetchFn = vi.fn(async (..._args: unknown[]) =>
      new Response(
        JSON.stringify({
          text: "hello world",
          language: "en",
          segments: [
            { text: "hello", start: 0, end: 0.4, avg_logprob: -0.1053605 },
            { text: "world", start: 0.4, end: 0.9, avg_logprob: -2.302585 },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const provider = createOpenRouterAsrProvider({ apiKey: "synthetic-key", fetch: fetchFn as unknown as typeof fetch });
    const out = await provider.transcribe({ languageTag: "en", consentId, signal: signal(), audio: new Uint8Array([82, 73, 70, 70]) });
    expect(out.transcript).toBe("hello world");
    expect(out.languageTag).toBe("en");
    expect(out.confidence).toBeCloseTo(0.1, 6);
    expect(out.segments).toHaveLength(2);
    const firstCall = fetchFn.mock.calls[0];
    if (firstCall === undefined) throw new Error("expected one provider fetch call");
    const form = (firstCall[1] as unknown as RequestInit).body as FormData;
    expect(form.get("response_format")).toBe("verbose_json");
    expect(form.get("timestamp_granularities[]")).toBe("segment");
  });

  it("text-only replies parse exactly as before (no invented detail)", async () => {
    const provider = createOpenRouterAsrProvider({
      apiKey: "synthetic-key",
      fetch: (async () => new Response(JSON.stringify({ text: "ok" }), { status: 200 })) as typeof fetch,
    });
    expect(await provider.transcribe({ languageTag: "en", consentId, signal: signal(), audio: AUDIO })).toEqual({
      provider: "openrouter",
      model: "openai/whisper-large-v3-turbo",
      transcript: "ok",
    });
  });
});

class FakeSarvamSocket implements SarvamSocketLike {
  readonly sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(private readonly onEnd: (socket: FakeSarvamSocket) => void) {
    queueMicrotask(() => this.onopen?.());
  }

  send(data: string): void {
    this.sent.push(data);
    const parsed = JSON.parse(data) as { event?: string };
    if (parsed.event === "end") {
      this.onEnd(this);
    }
  }

  close(): void {
    this.onclose?.();
  }

  emit(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

describe("Sarvam realtime streaming (X10, documented contract, not live-verified)", () => {
  it("maps language tags to realtime codes and builds the documented URL", () => {
    expect(sarvamRealtimeLanguageCode("hi")).toBe("hi-IN");
    expect(sarvamRealtimeLanguageCode("hi-Latn")).toBe("hi-IN");
    expect(sarvamRealtimeLanguageCode("ta-IN")).toBe("ta-IN");
    expect(sarvamRealtimeLanguageCode("ar")).toBe("auto");
    expect(sarvamRealtimeLanguageCode("xx")).toBe("auto");
    expect(sarvamRealtimeUrl("https://api.sarvam.ai", "hi-IN")).toBe(
      "wss://api.sarvam.ai/speech-to-text-realtime/ws?language_code=hi-IN&model=saaras%3Av4&return_timestamps=true",
    );
  });

  it("streams partials and finals over a fake socket; language confidence is NOT ASR confidence", async () => {
    let socket: FakeSarvamSocket | undefined;
    let seenUrl = "";
    let seenProtocols: readonly string[] = [];
    const providers = createSarvamProviders({
      apiKey: "synthetic-sarvam-key",
      fetch: vi.fn(async () => new Response("", { status: 500 })) as unknown as typeof fetch,
      webSocket: (url, protocols) => {
        seenUrl = url;
        seenProtocols = protocols;
        socket = new FakeSarvamSocket((s) => {
          s.emit({ event: "session.begin", request_id: "req-1" });
          s.emit({ event: "transcript.partial", utterance_idx: 0, text: "मुझे बुखार", language: "hi-IN" });
          s.emit({
            event: "transcript.final",
            utterance_idx: 0,
            text: "मुझे कल से बुखार है",
            language: "hi-IN",
            language_confidence: 0.99,
            start_s: 0.5,
            end_s: 1.25,
          });
          s.emit({ event: "session.end", request_id: "req-1", total_utterances: 1 });
        });
        return socket;
      },
    });
    const events = await collect(providers.asr, "hi", pcm16Wav(1600));
    expect(seenUrl).toContain("language_code=hi-IN");
    expect(seenProtocols).toEqual(["api-subscription-key.synthetic-sarvam-key"]);
    expect(socket?.sent.some((line) => line.includes('"audio_input"'))).toBe(true);
    expect(socket?.sent[socket.sent.length - 1]).toContain('"end"');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ kind: "interim", text: "मुझे बुखार", confidence: null, languageTag: "hi-IN", utteranceIndex: 0 });
    expect(events[1]).toMatchObject({ kind: "final", text: "मुझे कल से बुखार है", confidence: null, languageTag: "hi-IN" });
    expect(events[1]?.segment).toEqual({
      text: "मुझे कल से बुखार है",
      startMs: 500,
      endMs: 1250,
      confidence: null,
      languageTag: "hi-IN",
    });
  });

  it("fatal wire errors surface as typed provider errors with the status only", async () => {
    const providers = createSarvamProviders({
      apiKey: "synthetic-sarvam-key",
      fetch: vi.fn(async () => new Response("", { status: 500 })) as unknown as typeof fetch,
      webSocket: () =>
        new FakeSarvamSocket((s) => {
          s.emit({ event: "error", code: "invalid_subscription_key", is_fatal: true, message: "SYNTHETIC-SECRET-MARKER", status_code: 401 });
        }),
    });
    const attempt = collect(providers.asr, "hi", pcm16Wav(1600));
    await expect(attempt).rejects.toBeInstanceOf(ProviderHttpError);
    await expect(attempt).rejects.toMatchObject({ status: 401 });
    await expect(attempt).rejects.not.toMatchObject({ message: expect.stringContaining("SYNTHETIC-SECRET-MARKER") });
  });

  it("non-WAV audio falls back to the batch call as one final event", async () => {
    const urls: string[] = [];
    const providers = createSarvamProviders({
      apiKey: "synthetic-sarvam-key",
      fetch: (async (url: string | URL | Request) => {
        urls.push(String(url));
        return new Response(JSON.stringify({ transcript: "batch words", language_code: "hi-IN" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
      webSocket: () => {
        throw new Error("socket must not open for the batch fallback");
      },
    });
    const events = await collect(providers.asr, "hi", new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9]));
    expect(events).toEqual([
      { provider: "sarvam", model: "saaras:v4", kind: "final", text: "batch words", confidence: null, languageTag: "hi-IN" },
    ]);
    expect(urls).toEqual(["https://api.sarvam.ai/speech-to-text"]);
  });
});

describe("ASR routes over HTTP (X10)", () => {
  const at = "2026-11-18T10:00:00.000Z";
  const AUDIO_BASE64 = "U1lOVEhFVElD";

  async function setup(fixtures?: DemoFixtures) {
    const store = new MemoryCaseStore();
    const caseConsentId = createConsentId();
    const record: CaseRecord = {
      id: createCaseId(),
      createdAtISO: at,
      languagesSpoken: ["en"],
      scriptsObserved: ["Latn"],
      capabilityAtCapture: "full_voice",
      facts: [],
      consents: [{ id: caseConsentId, kind: "cloud_processing", granted: true, recordedAtISO: at, language: "en" }],
      answers: [],
      translationStatus: "not_requested",
      ocrCandidates: [],
      redFlagState: "not_screened",
      redFlagEvidence: [],
      clinicianStatus: "needs_review",
      prescriptions: [],
      provenance: [],
      auditEvents: [],
    };
    await store.upsert(record);
    const app = createApp({ demoMode: true }, { store, ...(fixtures === undefined ? {} : { fixtures }) });
    return { app, store, caseId: record.id, consentId: caseConsentId };
  }

  const post = (app: ReturnType<typeof createApp>, path: string, body: unknown) =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("batch ASR forwards confidence/language/segments when a fixture declares them", async () => {
    const loaded = loadFixtures(DEFAULT_FIXTURE_ROOT);
    const fixtures: DemoFixtures = {
      ...loaded,
      asr: [
        {
          id: "asr-en-01",
          languageTag: "en",
          output: {
            transcript: "hello world",
            confidence: 0.8,
            languageTag: "en",
            segments: [
              { text: "hello", startMs: 0, endMs: 400, confidence: 0.9 },
              { text: "world", startMs: 400, endMs: 900, confidence: 0.8 },
            ],
          },
        },
      ],
    };
    const harness = await setup(fixtures);
    const response = await post(harness.app, "/v1/asr", {
      consentId: harness.consentId,
      languageTag: "en",
      fixtureId: "asr-en-01",
      audioBase64: AUDIO_BASE64,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result).toEqual({
      transcript: "hello world",
      confidence: 0.8,
      languageTag: "en",
      segments: [
        { text: "hello", startMs: 0, endMs: 400, confidence: 0.9 },
        { text: "world", startMs: 400, endMs: 900, confidence: 0.8 },
      ],
    });
  });

  it("stream route emits NDJSON interim/final/result lines and stores provenance", async () => {
    const harness = await setup();
    const response = await post(harness.app, "/v1/asr/stream", {
      consentId: harness.consentId,
      languageTag: "en",
      caseId: harness.caseId,
      fixtureId: "asr-en-01",
      audioBase64: AUDIO_BASE64,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    const lines = (await response.text()).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]?.type).toBe("interim");
    expect(lines[lines.length - 2]?.type).toBe("final");
    const terminal = lines[lines.length - 1];
    expect(terminal?.type).toBe("result");
    expect(terminal?.result).toMatchObject({ transcript: "Synthetic patient: I take one test tablet each morning." });
    expect(terminal?.provenance).toMatchObject({ provider: "demo-fixture", model: "fixture-v1", language: "en" });
    const stored = await harness.store.provenanceFor(harness.caseId);
    expect(stored).toHaveLength(1);
  });

  it("stream route refuses without stored consent before any provider event", async () => {
    const harness = await setup();
    const response = await post(harness.app, "/v1/asr/stream", {
      consentId: createConsentId(),
      languageTag: "en",
      audioBase64: AUDIO_BASE64,
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "consent_required" } });
  });
});
