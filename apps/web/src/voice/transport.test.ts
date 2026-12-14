import { afterEach, describe, expect, it, vi } from "vitest";
import { createVoiceTransport, type VoiceTransportState } from "./transport";

/** Minimal MediaRecorder fake (same shape as intake/recorder.test.ts). */
class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported(type: string): boolean {
    return type.includes("webm");
  }
  state = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onerror: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private listeners = new Set<() => void>();
  constructor(_stream: MediaStream, _options: MediaRecorderOptions) {
    FakeMediaRecorder.instances.push(this);
  }
  start(timeslice: number): void {
    this.state = "recording";
    this.timer = setInterval(() => {
      this.ondataavailable?.({ data: new Blob([new Uint8Array([7])], { type: "audio/webm;codecs=opus" }) });
    }, timeslice);
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([new Uint8Array([7])], { type: "audio/webm;codecs=opus" }) });
    this.listeners.forEach((listener) => listener());
  }
  addEventListener(type: string, listener: () => void): void {
    if (type === "stop") this.listeners.add(listener);
  }
  dispatchEvent(event: Event): boolean {
    if (event.type === "stop") this.listeners.forEach((listener) => listener());
    return true;
  }
}

type FakeSRBehavior = "ok" | "error" | "throw";

class FakeSpeechRecognition {
  static behavior: FakeSRBehavior = "ok";
  static instances: FakeSpeechRecognition[] = [];
  lang = "";
  interimResults = false;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() {
    FakeSpeechRecognition.instances.push(this);
  }
  start(): void {
    if (FakeSpeechRecognition.behavior === "throw") throw new Error("no audio capture");
    if (FakeSpeechRecognition.behavior === "error") this.onerror?.({ error: "no-speech" });
  }
  stop(): void {
    this.onend?.();
  }
  emit(transcript: string): void {
    this.onresult?.({ results: [[{ transcript }]] });
  }
}

const CONSENT_ID = "10000000-0000-4000-8000-000000000001";

function fakeStream(): MediaStream {
  return { getTracks: () => [{ stop: () => undefined }] } as unknown as MediaStream;
}

function stubMic(impl: () => Promise<MediaStream>): void {
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: impl } });
}

function asrFetch(transcript: string): typeof fetch {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      result: { transcript },
      provenance: {
        provider: "local",
        model: "fixture",
        language: "en",
        consentId: CONSENT_ID,
        timestamp: new Date().toISOString(),
        retentionNote: "test fixture",
      },
    }),
  })) as unknown as typeof fetch;
}

function setup(fetchFn: typeof fetch, consentId: string | null = CONSENT_ID) {
  const transcripts: string[] = [];
  const states: VoiceTransportState[] = [];
  const errors: string[] = [];
  const transport = createVoiceTransport(
    { languageTag: "en", consentId, caseId: CONSENT_ID, fetchFn },
    {
      onTranscript: (text) => transcripts.push(text),
      onState: (state) => states.push(state),
      onError: (kind) => errors.push(kind),
    },
  );
  return { transport, transcripts, states, errors };
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeMediaRecorder.instances = [];
  FakeSpeechRecognition.instances = [];
  FakeSpeechRecognition.behavior = "ok";
});

describe("voice transport fallback chain", () => {
  it("(a) no-SR WebView: recorder Tier 3 captures and ASR transcript lands", async () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    stubMic(async () => fakeStream());
    const fetchFn = asrFetch("namaste doctor");
    const { transport, transcripts, states, errors } = setup(fetchFn);

    await transport.start();
    expect(transport.tier()).toBe("recorder");
    await transport.stop();

    expect(transcripts).toEqual(["namaste doctor"]);
    expect(errors).toEqual([]);
    expect(states).toEqual(["listening", "processing", "idle"]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const init = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1] as { body: string };
    expect(JSON.parse(init.body)).toMatchObject({ consentId: CONSENT_ID, languageTag: "en" });
    transport.dispose();
  });

  it("(b) SR permission denied + mic denied: actionable denied error, no transcript", async () => {
    vi.stubGlobal("window", { SpeechRecognition: FakeSpeechRecognition });
    FakeSpeechRecognition.behavior = "error";
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    stubMic(async () => {
      throw new Error("permission denied");
    });
    const fetchFn = asrFetch("never");
    const { transport, transcripts, errors } = setup(fetchFn);

    await transport.start();
    await vi.waitFor(() => expect(errors).toEqual(["denied"]));

    expect(transcripts).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
    transport.dispose();
  });

  it("(c) noisy-room SR error: auto-falls back to recorder instead of a dead end", async () => {
    vi.stubGlobal("window", { SpeechRecognition: FakeSpeechRecognition });
    FakeSpeechRecognition.behavior = "error";
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    stubMic(async () => fakeStream());
    const fetchFn = asrFetch("from the recorder");
    const { transport, transcripts, errors } = setup(fetchFn);

    await transport.start();
    await vi.waitFor(() => expect(transport.tier()).toBe("recorder"));
    await transport.stop();

    expect(transcripts).toEqual(["from the recorder"]);
    expect(errors).toEqual([]);
    transport.dispose();
  });

  it("SR start() throwing (locked-down WebView) also falls back to the recorder", async () => {
    vi.stubGlobal("window", { SpeechRecognition: FakeSpeechRecognition });
    FakeSpeechRecognition.behavior = "throw";
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    stubMic(async () => fakeStream());
    const { transport, transcripts, errors } = setup(asrFetch("fallback words"));

    await transport.start();
    expect(transport.tier()).toBe("recorder");
    await transport.stop();

    expect(transcripts).toEqual(["fallback words"]);
    expect(errors).toEqual([]);
    transport.dispose();
  });

  it("Tier 2 happy path: SR transcript is delivered with no ASR call", async () => {
    vi.stubGlobal("window", { SpeechRecognition: FakeSpeechRecognition });
    FakeSpeechRecognition.behavior = "ok";
    const fetchFn = asrFetch("never");
    const { transport, transcripts, errors } = setup(fetchFn);

    await transport.start();
    expect(transport.tier()).toBe("sr");
    FakeSpeechRecognition.instances[0]!.emit("typed by voice");
    await transport.stop();

    expect(transcripts).toEqual(["typed by voice"]);
    expect(errors).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
    transport.dispose();
  });

  it("SR error after speech still delivers what was heard (no recorder/ASR call)", async () => {
    vi.stubGlobal("window", { SpeechRecognition: FakeSpeechRecognition });
    FakeSpeechRecognition.behavior = "ok";
    const fetchFn = asrFetch("never");
    const { transport, transcripts, errors } = setup(fetchFn);

    await transport.start();
    FakeSpeechRecognition.instances[0]!.emit("words before the error");
    FakeSpeechRecognition.instances[0]!.onerror?.({ error: "network" });

    expect(transcripts).toEqual(["words before the error"]);
    expect(errors).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
    transport.dispose();
  });

  it("interim-only speech is delivered when Chrome ends the session on its own", async () => {
    vi.stubGlobal("window", { SpeechRecognition: FakeSpeechRecognition });
    FakeSpeechRecognition.behavior = "ok";
    const { transport, transcripts, errors } = setup(asrFetch("never"));

    await transport.start();
    const rec = FakeSpeechRecognition.instances[0]!;
    rec.onresult?.({
      resultIndex: 0,
      results: [[{ transcript: "my fever started yesterday", isFinal: false }]],
    } as never);
    rec.onend?.();

    expect(transcripts).toEqual(["my fever started yesterday"]);
    expect(errors).toEqual([]);
    transport.dispose();
  });

  it("ASR failure after capture surfaces an unavailable error (composer stays usable)", async () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    stubMic(async () => fakeStream());
    const fetchFn = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })) as unknown as typeof fetch;
    const { transport, transcripts, errors } = setup(fetchFn);

    await transport.start();
    await transport.stop();

    expect(transcripts).toEqual([]);
    expect(errors).toEqual(["unavailable"]);
    expect(transport.active()).toBe(false);
    transport.dispose();
  });

  it("recorder tier reports the ASR confidence with the transcript (X10)", async () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    stubMic(async () => fakeStream());
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: { transcript: "quiet words", confidence: 0.4, segments: [{ text: "quiet", confidence: 0.4 }, { text: "words", confidence: 0.9 }] },
        provenance: {
          provider: "local",
          model: "fixture",
          language: "en",
          consentId: CONSENT_ID,
          timestamp: new Date().toISOString(),
          retentionNote: "test fixture",
        },
      }),
    })) as unknown as typeof fetch;
    const seen: { text: string; confidence: number | null }[] = [];
    const transport = createVoiceTransport(
      { languageTag: "en", consentId: CONSENT_ID, caseId: CONSENT_ID, fetchFn },
      { onTranscript: (text, _tier, _auto, confidence) => seen.push({ text, confidence }) },
    );
    await transport.start();
    await transport.stop();
    // Worst-segment confidence (0.4), not the aggregate the stub also sent at face value.
    expect(seen).toEqual([{ text: "quiet words", confidence: 0.4 }]);
    transport.dispose();
  });

  it("SR tier reports the minimum alternative confidence when the platform gives one (X10)", async () => {
    vi.stubGlobal("window", { SpeechRecognition: FakeSpeechRecognition });
    FakeSpeechRecognition.behavior = "ok";
    const seen: { text: string; confidence: number | null }[] = [];
    const transport = createVoiceTransport(
      { languageTag: "en", consentId: CONSENT_ID, caseId: CONSENT_ID, fetchFn: asrFetch("never") },
      { onTranscript: (text, _tier, _auto, confidence) => seen.push({ text, confidence }) },
    );
    await transport.start();
    const rec = FakeSpeechRecognition.instances[0]!;
    rec.onresult?.({
      resultIndex: 0,
      results: [[{ transcript: "first words", confidence: 0.92 }], [{ transcript: "second words", confidence: 0.61 }]],
    } as never);
    await transport.stop();
    expect(seen).toEqual([{ text: "first words second words", confidence: 0.61 }]);
    transport.dispose();
  });

  it("without a consent id Tier 3 is unavailable instead of recording to nowhere", async () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    stubMic(async () => fakeStream());
    const { transport, transcripts, errors } = setup(asrFetch("never"), null);

    await transport.start();

    expect(transcripts).toEqual([]);
    expect(errors).toEqual(["unavailable"]);
    expect(FakeMediaRecorder.instances).toHaveLength(0);
    transport.dispose();
  });
});
