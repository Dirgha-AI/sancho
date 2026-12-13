import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_DEMO_CONSENT_ID,
  estimateSpeechDurationMs,
  pickBestVoice,
  resolveSpeechLocale,
  serverTtsFallback,
  speakText,
  speakTextBilingual,
  stopSpeech,
  type VoiceLike,
} from "./tts";

const WAV_BASE64 = btoa("RIFF\x00\x00\x00\x00WAVEfmt ");

function ttsJsonResponse(audioBase64 = WAV_BASE64, language = "hi"): Response {
  return new Response(
    JSON.stringify({
      result: { audioBase64 },
      provenance: {
        provider: "smallest",
        model: "lightning_v3.1_pro",
        language,
        consentId: DEFAULT_DEMO_CONSENT_ID,
        timestamp: "2026-12-13T00:00:00.000Z",
        retentionNote: "Sent to the provider for this call only. The gateway keeps no copy. Provider terms apply.",
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

async function flushMicrotasks(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

class MockAudio {
  static instances: MockAudio[] = [];
  src: string;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play = vi.fn(async (): Promise<void> => undefined);
  pause = vi.fn((): void => undefined);
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor(src = "") {
    this.src = src;
    MockAudio.instances.push(this);
  }

  addEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set<() => void>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: "ended" | "error"): void {
    for (const listener of Array.from(this.listeners.get(type) ?? [])) {
      listener();
    }
    if (type === "ended") {
      this.onended?.();
    } else {
      this.onerror?.();
    }
  }
}

class MockUtterance {
  text: string;
  lang = "";
  voice: VoiceLike | null = null;
  rate = 1;
  pitch = 1;
  volume = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

describe("bilingual tts helpers", () => {
  it("maps Hindi, Hinglish, Tamil, and English tags to regional speech locales", () => {
    expect(resolveSpeechLocale("hi")).toBe("hi-IN");
    expect(resolveSpeechLocale("hi-Latn")).toBe("hi-IN");
    expect(resolveSpeechLocale("ta")).toBe("ta-IN");
    expect(resolveSpeechLocale("en")).toBe("en-IN");
  });

  it("picks the local Hindi voice first and never falls back to an English voice for Hindi", () => {
    const voices: VoiceLike[] = [
      { lang: "en-US", name: "Samantha", localService: true },
      { lang: "hi-IN", name: "Hindi Generic", localService: true },
      { lang: "hi-IN", name: "Google हिन्दी", localService: false },
    ];
    // On-device voices win over remote: Android engines can stay silent
    // with remote voices (the owner's Samsung symptom).
    expect(pickBestVoice(voices, "hi-IN")?.name).toBe("Hindi Generic");

    const englishOnly: VoiceLike[] = [{ lang: "en-US", name: "Samantha", localService: true }];
    expect(pickBestVoice(englishOnly, "hi-IN")).toBeNull();
  });

  it("clamps fallback reading duration cleanly", () => {
    expect(estimateSpeechDurationMs("हाँ")).toBe(1100);
    expect(estimateSpeechDurationMs("word ".repeat(30))).toBe(4200);
  });
});

describe("server TTS fallback and speakText playback", () => {
  afterEach(() => {
    stopSpeech();
    MockAudio.instances = [];
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("posts to /v1/tts with DEFAULT_DEMO_CONSENT_ID, plays decoded audio, revokes Blob URL, and invokes onStart/onEnd", async () => {
    vi.stubGlobal("Audio", MockAudio);
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL");
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => ttsJsonResponse());
    const onStart = vi.fn();
    const onEnd = vi.fn();

    const playPromise = serverTtsFallback({
      text: "नमस्ते",
      languageTag: "hi",
      fetch: fetchFn as unknown as typeof fetch,
      onStart,
      onEnd,
    });
    await flushMicrotasks();

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe("/v1/tts");
    expect(init?.method).toBe("POST");
    expect(init?.signal).toBeDefined();
    expect(JSON.parse(String(init?.body))).toEqual({
      consentId: DEFAULT_DEMO_CONSENT_ID,
      languageTag: "hi",
      text: "नमस्ते",
    });

    expect(MockAudio.instances).toHaveLength(1);
    const audio = MockAudio.instances[0]!;
    expect(audio.src.startsWith("blob:")).toBe(true);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onEnd).not.toHaveBeenCalled();

    audio.emit("ended");
    await expect(playPromise).resolves.toBe(true);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith(audio.src);
  });

  it("includes voice in the /v1/tts payload when supplied (serverTtsFallback)", async () => {
    vi.stubGlobal("Audio", MockAudio);
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => ttsJsonResponse(WAV_BASE64, "en"));
    const onStart = vi.fn();
    const onEnd = vi.fn();

    const playPromise = serverTtsFallback({
      text: "Hello Kamala",
      languageTag: "en",
      voice: "kamala",
      fetch: fetchFn as unknown as typeof fetch,
      onStart,
      onEnd,
    });
    await flushMicrotasks();

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [, init] = fetchFn.mock.calls[0] ?? [];
    expect(JSON.parse(String(init?.body))).toEqual({
      consentId: DEFAULT_DEMO_CONSENT_ID,
      languageTag: "en",
      text: "Hello Kamala",
      voice: "kamala",
    });

    MockAudio.instances[0]!.emit("ended");
    await expect(playPromise).resolves.toBe(true);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("forwards voice on the server-first path and still prefers server TTS (consentId supplied)", async () => {
    const synthSpeak = vi.fn((utterance: MockUtterance) => {
      utterance.onstart?.();
      utterance.onend?.();
    });
    vi.stubGlobal("window", {
      speechSynthesis: {
        getVoices: () => [{ lang: "en-IN", name: "Microsoft Heera - English (India)", localService: true }],
        speak: synthSpeak,
        cancel: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    vi.stubGlobal("SpeechSynthesisUtterance", MockUtterance);
    vi.stubGlobal("Audio", MockAudio);
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => ttsJsonResponse(WAV_BASE64, "en"));
    vi.stubGlobal("fetch", fetchFn);
    const onStart = vi.fn();
    const onEnd = vi.fn();

    const speakPromise = speakTextBilingual({
      text: "Hello there",
      languageTag: "en",
      consentId: "10000000-0000-4000-8000-000000000001",
      voice: "agent",
      onStart,
      onEnd,
    });
    await vi.waitFor(() => {
      expect(MockAudio.instances).toHaveLength(1);
    });
    expect(synthSpeak).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [, init] = fetchFn.mock.calls[0] ?? [];
    expect(JSON.parse(String(init?.body))).toEqual({
      consentId: "10000000-0000-4000-8000-000000000001",
      languageTag: "en",
      text: "Hello there",
      voice: "agent",
    });

    MockAudio.instances[0]!.emit("ended");
    await speakPromise;
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("falls back to /v1/tts when window.speechSynthesis is unavailable", async () => {
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("Audio", MockAudio);
    const fetchFn = vi.fn(async () => ttsJsonResponse());
    vi.stubGlobal("fetch", fetchFn);
    const onStart = vi.fn();
    const onEnd = vi.fn();

    const speakPromise = speakTextBilingual({ text: "नमस्ते", languageTag: "hi", onStart, onEnd });
    await flushMicrotasks();

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(MockAudio.instances).toHaveLength(1);
    expect(onStart).toHaveBeenCalledTimes(1);

    MockAudio.instances[0]!.emit("ended");
    await speakPromise;
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("falls back to /v1/tts when speechSynthesis has no matching voice for the language", async () => {
    const synthSpeak = vi.fn();
    vi.stubGlobal("window", {
      speechSynthesis: {
        getVoices: () => [{ lang: "en-US", name: "Samantha", localService: true }],
        speak: synthSpeak,
        cancel: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    vi.stubGlobal("SpeechSynthesisUtterance", MockUtterance);
    vi.stubGlobal("Audio", MockAudio);
    const fetchFn = vi.fn(async () => ttsJsonResponse());
    vi.stubGlobal("fetch", fetchFn);
    const onStart = vi.fn();
    const onEnd = vi.fn();

    const speakPromise = speakTextBilingual({ text: "बुखार कब से है?", languageTag: "hi", onStart, onEnd });
    await flushMicrotasks();

    expect(synthSpeak).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(MockAudio.instances).toHaveLength(1);
    expect(onStart).toHaveBeenCalledTimes(1);

    MockAudio.instances[0]!.emit("ended");
    await speakPromise;
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("falls back to /v1/tts when SpeechSynthesisUtterance fires onerror", async () => {
    const synthSpeak = vi.fn((utterance: MockUtterance) => {
      utterance.onerror?.();
    });
    vi.stubGlobal("window", {
      speechSynthesis: {
        getVoices: () => [{ lang: "hi-IN", name: "Google हिन्दी", localService: false }],
        speak: synthSpeak,
        cancel: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    vi.stubGlobal("SpeechSynthesisUtterance", MockUtterance);
    vi.stubGlobal("Audio", MockAudio);
    const fetchFn = vi.fn(async () => ttsJsonResponse());
    vi.stubGlobal("fetch", fetchFn);
    const onStart = vi.fn();
    const onEnd = vi.fn();

    const speakPromise = speakTextBilingual({ text: "नमस्ते", languageTag: "hi", onStart, onEnd });
    // Speak is deferred a tick after any cancel(); wait for the full chain:
    // explicit voice errors, lang-only retry errors, then server TTS plays.
    await vi.waitFor(() => {
      expect(synthSpeak).toHaveBeenCalledTimes(2);
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(MockAudio.instances).toHaveLength(1);
    });
    expect(onStart).toHaveBeenCalledTimes(1);

    MockAudio.instances[0]!.emit("ended");
    await speakPromise;
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("prefers server TTS when a consentId is supplied (chat voice loop)", async () => {
    const synthSpeak = vi.fn((utterance: MockUtterance) => {
      utterance.onstart?.();
      utterance.onend?.();
    });
    vi.stubGlobal("window", {
      speechSynthesis: {
        getVoices: () => [{ lang: "en-IN", name: "Microsoft Heera - English (India)", localService: true }],
        speak: synthSpeak,
        cancel: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    vi.stubGlobal("SpeechSynthesisUtterance", MockUtterance);
    vi.stubGlobal("Audio", MockAudio);
    const fetchFn = vi.fn(async () => ttsJsonResponse(WAV_BASE64, "en"));
    vi.stubGlobal("fetch", fetchFn);
    const onStart = vi.fn();
    const onEnd = vi.fn();

    const speakPromise = speakTextBilingual({
      text: "Hello there",
      languageTag: "en",
      consentId: "10000000-0000-4000-8000-000000000001",
      onStart,
      onEnd,
    });
    await vi.waitFor(() => {
      expect(MockAudio.instances).toHaveLength(1);
    });
    expect(synthSpeak).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);

    MockAudio.instances[0]!.emit("ended");
    await speakPromise;
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("finishes silently without claiming speech when /v1/tts returns 503 or is offline", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", undefined);

    const fetch503 = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetch503);
    const onStart503 = vi.fn();
    const onEnd503 = vi.fn();

    await expect(speakTextBilingual({ text: "नमस्ते", languageTag: "hi", onStart: onStart503, onEnd: onEnd503 })).resolves.toBeUndefined();
    // No audible path: never claims "speaking", ends immediately.
    expect(onStart503).not.toHaveBeenCalled();
    expect(onEnd503).toHaveBeenCalledTimes(1);

    const fetchOffline = vi.fn(async () => {
      throw new Error("offline");
    });
    vi.stubGlobal("fetch", fetchOffline);
    const onStartOffline = vi.fn();
    const onEndOffline = vi.fn();

    await expect(speakTextBilingual({ text: "नमस्ते", languageTag: "hi", onStart: onStartOffline, onEnd: onEndOffline })).resolves.toBeUndefined();
    expect(onStartOffline).not.toHaveBeenCalled();
    expect(onEndOffline).toHaveBeenCalledTimes(1);
  });

  it("returns false and cleans up Blob URL when Audio.play rejects before playback starts", async () => {
    class RejectingAudio extends MockAudio {
      override play = vi.fn(async (): Promise<void> => {
        throw new Error("NotSupportedError");
      });
    }
    vi.stubGlobal("Audio", RejectingAudio);
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL");
    const fetchFn = vi.fn(async () => ttsJsonResponse(WAV_BASE64, "en"));
    const onStart = vi.fn();
    const onEnd = vi.fn();

    const ok = await serverTtsFallback({
      text: "Hello",
      languageTag: "en",
      fetch: fetchFn as unknown as typeof fetch,
      onStart,
      onEnd,
    });

    expect(ok).toBe(false);
    expect(onStart).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
    expect(revokeSpy).toHaveBeenCalledTimes(1);
  });

  it("stops active server TTS playback via stopSpeech(), revoking Blob URL and calling onEnd once", async () => {
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("Audio", MockAudio);
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL");
    vi.stubGlobal("fetch", vi.fn(async () => ttsJsonResponse()));
    const onStart = vi.fn();
    const onEnd = vi.fn();

    const speakPromise = speakTextBilingual({ text: "नमस्ते", languageTag: "hi", onStart, onEnd });
    await flushMicrotasks();

    const audio = MockAudio.instances[0]!;
    stopSpeech();
    await speakPromise;

    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith(audio.src);
    expect(onEnd).toHaveBeenCalledTimes(1);

    audio.emit("ended");
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("supports positional speakText(text, lang, onEnd, onStart) signature", async () => {
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("Audio", MockAudio);
    const fetchFn = vi.fn(async () => ttsJsonResponse(WAV_BASE64, "en"));
    vi.stubGlobal("fetch", fetchFn);
    const onStart = vi.fn();
    const onEnd = vi.fn();

    const speakPromise = speakText("Hello patient", "en", onEnd, onStart);
    await flushMicrotasks();

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onEnd).not.toHaveBeenCalled();

    MockAudio.instances[0]!.emit("ended");
    await speakPromise;
    expect(onEnd).toHaveBeenCalledTimes(1);
  });
});
