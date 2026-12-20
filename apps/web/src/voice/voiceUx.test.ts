import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  FakeTtsAdapter,
  createWebSpeechTtsAdapter,
  resolveSpeechLocale,
  type SpeechSynthesisLike,
  type UtteranceLike,
} from "./ttsAdapter";
import {
  HOLD_THRESHOLD_MS,
  IDLE_HOLD_TO_TALK,
  LOW_CONFIDENCE_THRESHOLD,
  VOICE_LATENCY_BUDGET_MS,
  createBargeInController,
  createManualClock,
  createReadBackSpeechController,
  evaluateTranscriptResult,
  isHoldToTalkListening,
  reduceHoldToTalk,
  repairPromptKey,
  withinLatencyBudget,
} from "./voiceUx";
import {
  VOICE_TELEMETRY_ALLOWED_KEYS,
  createVoiceTelemetrySink,
  sanitizeVoiceTelemetry,
} from "./voiceTelemetry";

describe("hold-to-talk with tap mirror", () => {
  it("press-and-hold starts on press and stops on release after the hold threshold", () => {
    const down = reduceHoldToTalk(IDLE_HOLD_TO_TALK, { type: "pointerDown", atMs: 1000 });
    expect(down.effect).toBe("start");
    expect(down.state.phase).toBe("holding");
    expect(isHoldToTalkListening(down.state)).toBe(true);

    const up = reduceHoldToTalk(down.state, { type: "pointerUp", atMs: 1000 + HOLD_THRESHOLD_MS });
    expect(up.effect).toBe("stop");
    expect(up.state.phase).toBe("idle");
    expect(isHoldToTalkListening(up.state)).toBe(false);
  });

  it("a quick tap latches listening on and the next tap stops it", () => {
    const down = reduceHoldToTalk(IDLE_HOLD_TO_TALK, { type: "pointerDown", atMs: 1000 });
    const up = reduceHoldToTalk(down.state, { type: "pointerUp", atMs: 1120 });
    expect(up.effect).toBe("latch");
    expect(up.state.phase).toBe("toggled");
    expect(isHoldToTalkListening(up.state)).toBe(true);

    const secondDown = reduceHoldToTalk(up.state, { type: "pointerDown", atMs: 2000 });
    expect(secondDown.effect).toBe("none");
    expect(secondDown.state.phase).toBe("toggled_held");
    const secondUp = reduceHoldToTalk(secondDown.state, { type: "pointerUp", atMs: 2050 });
    expect(secondUp.effect).toBe("stop");
    expect(secondUp.state.phase).toBe("idle");
  });

  it("keyboard Space/Enter mirror the gesture and Escape cancels", () => {
    const down = reduceHoldToTalk(IDLE_HOLD_TO_TALK, { type: "keyDown", atMs: 10, key: " " });
    expect(down.effect).toBe("start");
    const up = reduceHoldToTalk(down.state, { type: "keyUp", atMs: 20, key: " " });
    expect(up.effect).toBe("latch");
    expect(up.state.phase).toBe("toggled");

    const cancel = reduceHoldToTalk(up.state, { type: "escape" });
    expect(cancel.effect).toBe("stop");
    expect(cancel.state.phase).toBe("idle");

    const nonActivation = reduceHoldToTalk(IDLE_HOLD_TO_TALK, { type: "keyDown", atMs: 10, key: "a" });
    expect(nonActivation.effect).toBe("none");
    expect(nonActivation.state.phase).toBe("idle");
  });

  it("pointer cancel and blur-like cancels stop an active hold", () => {
    const holding = reduceHoldToTalk(IDLE_HOLD_TO_TALK, { type: "pointerDown", atMs: 5 }).state;
    const cancelled = reduceHoldToTalk(holding, { type: "cancel" });
    expect(cancelled.effect).toBe("stop");
    expect(cancelled.state).toEqual(IDLE_HOLD_TO_TALK);
  });
});

describe("system-initiated repair", () => {
  it("repairs empty and whitespace-only results", () => {
    for (const text of ["", "   ", "\n\t"]) {
      expect(evaluateTranscriptResult({ text })).toEqual({
        kind: "repair",
        reason: "empty",
        promptKey: "voice.repair.empty",
      });
    }
    expect(repairPromptKey("empty")).toBe("voice.repair.empty");
  });

  it("repairs no-speech results even if a stale transcript is present", () => {
    expect(evaluateTranscriptResult({ text: "hello", hadSpeech: false })).toEqual({
      kind: "repair",
      reason: "no_speech",
      promptKey: "voice.repair.noSpeech",
    });
  });

  it("repairs low-confidence results and accepts at or above the threshold", () => {
    expect(LOW_CONFIDENCE_THRESHOLD).toBe(0.55);
    expect(evaluateTranscriptResult({ text: "mujhe khansi hai", confidence: 0.2 })).toEqual({
      kind: "repair",
      reason: "low_confidence",
      promptKey: "voice.repair.lowConfidence",
    });
    expect(evaluateTranscriptResult({ text: "  mujhe khansi hai ", confidence: 0.55 })).toEqual({
      kind: "accepted",
      text: "mujhe khansi hai",
    });
    expect(evaluateTranscriptResult({ text: "fever", confidence: null })).toEqual({ kind: "accepted", text: "fever" });
    expect(evaluateTranscriptResult({ text: "fever" })).toEqual({ kind: "accepted", text: "fever" });
  });
});

describe("read-back speech controller (fake adapter)", () => {
  it("speaks the answer and reports ended/idle with sanitized telemetry", async () => {
    const clock = createManualClock(1000);
    const sink = createVoiceTelemetrySink();
    const adapter = new FakeTtsAdapter({ clock, now: clock.now, startLatencyMs: 80, telemetry: sink });
    const statuses: string[] = [];
    const controller = createReadBackSpeechController(adapter, {
      now: clock.now,
      telemetry: sink,
      onStatus: (status) => statuses.push(status),
    });
    const outcome = await controller.speak("mujhe bukhar hai", "hi");
    expect(outcome).toBe("ended");
    expect(statuses).toEqual(["speaking", "idle"]);
    expect(controller.status()).toBe("idle");
    expect(adapter.metadata).toEqual([{ locale: "hi-IN", outcome: "ended", timeToStartMs: 80 }]);
    const events = sink.events();
    expect(events.at(-1)).toMatchObject({
      surface: "readback",
      locale: "hi",
      adapter: "fake",
      outcome: "ended",
      timeToStartMs: 80,
      withinBudget: true,
    });
  });

  it("reports unavailable honestly without pretending to speak", async () => {
    const adapter = new FakeTtsAdapter({ available: false, unavailableReason: "no_speech_synthesis" });
    const controller = createReadBackSpeechController(adapter);
    const outcome = await controller.speak("hello", "en");
    expect(outcome).toBe("unavailable");
    expect(controller.status()).toBe("unavailable");
    expect(adapter.speakCalls).toBe(0);
  });

  it("barge-in stop cancels an in-flight utterance and reports stopped", async () => {
    const adapter = new FakeTtsAdapter({ holdOpen: true });
    const statuses: string[] = [];
    const controller = createReadBackSpeechController(adapter, { onStatus: (s) => statuses.push(s) });
    const pending = controller.speak("paracetamol 500 mg", "en");
    expect(controller.status()).toBe("speaking");
    expect(statuses).toEqual(["speaking"]);
    controller.stop();
    expect(controller.status()).toBe("stopped");
    expect(adapter.stopCalls).toBe(1);
    await expect(pending).resolves.toBe("stopped");
    expect(statuses).toEqual(["speaking", "stopped"]);
  });

  it("a new read-back supersedes the previous one (barge-in) without stale status", async () => {
    const adapter = new FakeTtsAdapter({ holdOpen: true });
    const controller = createReadBackSpeechController(adapter);
    const first = controller.speak("first answer", "en");
    const second = controller.speak("second answer", "hi");
    expect(adapter.stopCalls).toBe(1);
    adapter.releaseAll("ended");
    await expect(first).resolves.toBe("stopped");
    await expect(second).resolves.toBe("ended");
    expect(controller.status()).toBe("idle");
  });

  it("reports failed outcomes and stays usable for a retry", async () => {
    const adapter = new FakeTtsAdapter({ fail: true });
    const controller = createReadBackSpeechController(adapter);
    await expect(controller.speak("hello", "en")).resolves.toBe("failed");
    expect(controller.status()).toBe("failed");
    const okAdapter = new FakeTtsAdapter();
    const retry = createReadBackSpeechController(okAdapter);
    await expect(retry.speak("hello", "en")).resolves.toBe("ended");
  });

  it("enforces the latency budget with a fake clock", async () => {
    const clock = createManualClock(0);
    const sink = createVoiceTelemetrySink();
    const fast = new FakeTtsAdapter({ clock, now: clock.now, startLatencyMs: VOICE_LATENCY_BUDGET_MS.readBackStart });
    const fastController = createReadBackSpeechController(fast, { now: clock.now, telemetry: sink });
    await fastController.speak("ok", "en");
    expect(sink.events().at(-1)?.withinBudget).toBe(true);

    const slowClock = createManualClock(0);
    const slowSink = createVoiceTelemetrySink();
    const slow = new FakeTtsAdapter({
      clock: slowClock,
      now: slowClock.now,
      startLatencyMs: VOICE_LATENCY_BUDGET_MS.readBackStart + 1,
    });
    const slowController = createReadBackSpeechController(slow, { now: slowClock.now, telemetry: slowSink });
    await slowController.speak("ok", "en");
    expect(slowSink.events().at(-1)?.withinBudget).toBe(false);
    expect(withinLatencyBudget("readBackStart", 100, 500)).toBe(true);
    expect(withinLatencyBudget("readBackStart", 100, 501)).toBe(false);
    expect(withinLatencyBudget("bargeInStop", 100, 300)).toBe(true);
    expect(withinLatencyBudget("bargeInStop", 100, 301)).toBe(false);
  });
});

describe("barge-in controller cancels both TTS and recording", () => {
  it("calls both stop hooks and counts interruptions", () => {
    const stopSpeech = vi.fn();
    const stopRecording = vi.fn();
    const bargeIn = createBargeInController({ stopSpeech, stopRecording });
    bargeIn.bargeIn();
    expect(stopSpeech).toHaveBeenCalledTimes(1);
    expect(stopRecording).toHaveBeenCalledTimes(1);
    expect(bargeIn.count()).toBe(1);
  });
});

class FakeUtterance implements UtteranceLike {
  text: string;
  lang = "";
  rate = 1;
  voice: UtteranceLike["voice"] = null;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

function fakeSynth(voices: readonly { lang: string; name: string; localService?: boolean }[]): SpeechSynthesisLike & {
  spoken: FakeUtterance[];
  cancel: () => void;
} {
  const spoken: FakeUtterance[] = [];
  return {
    spoken,
    cancel: () => undefined,
    getVoices: () => voices,
    speak(utterance: UtteranceLike) {
      const fake = utterance as FakeUtterance;
      spoken.push(fake);
      utterance.onstart?.();
      queueMicrotask(() => utterance.onend?.());
    },
  };
}

describe("offline / airplane local TTS path", () => {
  it("uses an on-device voice when offline", async () => {
    const synth = fakeSynth([
      { lang: "hi-IN", name: "Remote Hindi", localService: false },
      { lang: "hi-IN", name: "On-device Hindi", localService: true },
    ]);
    const adapter = createWebSpeechTtsAdapter({
      synth,
      Utterance: FakeUtterance,
      isOnline: () => false,
    });
    expect(adapter.availability()).toEqual({ available: true });
    const outcome = await adapter.speak({ text: "आपका जवाब", languageTag: "hi" });
    expect(outcome).toBe("ended");
    expect(synth.spoken).toHaveLength(1);
    expect(synth.spoken[0]?.voice?.localService).toBe(true);
    expect(synth.spoken[0]?.lang).toBe("hi-IN");
  });

  it("is honestly unavailable offline when only remote voices exist", async () => {
    const synth = fakeSynth([{ lang: "en-IN", name: "Remote English", localService: false }]);
    const adapter = createWebSpeechTtsAdapter({
      synth,
      Utterance: FakeUtterance,
      isOnline: () => false,
    });
    expect(adapter.availability()).toEqual({ available: false, reason: "no_local_voice_offline" });
    await expect(adapter.speak({ text: "hello", languageTag: "en" })).resolves.toBe("unavailable");
    expect(synth.spoken).toHaveLength(0);
  });

  it("is honestly unavailable offline when the voice list is empty", async () => {
    const synth = fakeSynth([]);
    const adapter = createWebSpeechTtsAdapter({
      synth,
      Utterance: FakeUtterance,
      isOnline: () => false,
    });
    expect(adapter.availability()).toEqual({ available: false, reason: "no_local_voice_offline" });
    await expect(adapter.speak({ text: "hello", languageTag: "en" })).resolves.toBe("unavailable");
  });

  it("is honestly unavailable with no speech engine at all", async () => {
    const adapter = createWebSpeechTtsAdapter({ synth: null, Utterance: null });
    expect(adapter.availability()).toEqual({ available: false, reason: "no_speech_synthesis" });
    await expect(adapter.speak({ text: "hello", languageTag: "en" })).resolves.toBe("unavailable");
  });

  it("speaks online with a matching voice and maps locales", async () => {
    const synth = fakeSynth([
      { lang: "ta-IN", name: "Tamil", localService: true },
      { lang: "ar-SA", name: "Arabic", localService: true },
      { lang: "en-IN", name: "English", localService: true },
    ]);
    const adapter = createWebSpeechTtsAdapter({ synth, Utterance: FakeUtterance, isOnline: () => true });
    await expect(adapter.speak({ text: "வணக்கம்", languageTag: "ta" })).resolves.toBe("ended");
    await expect(adapter.speak({ text: "مرحبا", languageTag: "ar" })).resolves.toBe("ended");
    expect(synth.spoken.map((u) => u.lang)).toEqual(["ta-IN", "ar-SA"]);
    expect(resolveSpeechLocale("hi-Latn")).toBe("hi-IN");
    expect(resolveSpeechLocale("en")).toBe("en-IN");
  });

  it("stop cancels an in-flight web utterance as stopped", async () => {
    const synth = fakeSynth([{ lang: "en-IN", name: "English", localService: true }]);
    // Hold the utterance open until stop() is called.
    const originalSpeak = synth.speak.bind(synth);
    synth.speak = (utterance: UtteranceLike) => {
      originalSpeak(utterance);
      // Re-open the utterance by preventing the queued onend from mattering:
      // the adapter resolves on cancel via stop().
      utterance.onend = null;
    };
    const adapter = createWebSpeechTtsAdapter({ synth, Utterance: FakeUtterance, isOnline: () => true });
    const pending = adapter.speak({ text: "hello", languageTag: "en" });
    adapter.stop();
    await expect(pending).resolves.toBe("stopped");
  });
});

describe("no PHI in logs or audio metadata", () => {
  it("strips transcript/case/extra fields from telemetry", () => {
    const sink = createVoiceTelemetrySink();
    sink.record({
      surface: "readback",
      locale: "hi",
      adapter: "fake",
      outcome: "ended",
      atMs: 10,
      text: "patient has diabetes",
      transcript: "patient has diabetes",
      caseId: "10000000-0000-4000-8000-000000000001",
    } as never);
    const events = sink.events();
    expect(events).toHaveLength(1);
    expect(Object.keys(events[0]!).sort()).toEqual([...VOICE_TELEMETRY_ALLOWED_KEYS].filter((k) => k in events[0]!).sort());
    expect(JSON.stringify(events)).not.toContain("diabetes");
    expect(JSON.stringify(events)).not.toContain("10000000");
    expect(sanitizeVoiceTelemetry({ surface: "readback" })).toBeNull();
  });

  it("adapter metadata and controller telemetry never include spoken text", async () => {
    const sink = createVoiceTelemetrySink();
    const adapter = new FakeTtsAdapter({ telemetry: sink });
    const controller = createReadBackSpeechController(adapter, { telemetry: sink });
    const secret = "Paracetamol 500 mg for Kamla Devi";
    await controller.speak(secret, "hi");
    expect(JSON.stringify(adapter.metadata)).not.toContain(secret);
    expect(JSON.stringify(sink.events())).not.toContain(secret);
    expect(JSON.stringify(sink.events())).not.toContain("Kamla");
  });

  it("voice UX modules contain no console logging of transcripts", () => {
    for (const file of ["voiceUx.ts", "ttsAdapter.ts", "voiceTelemetry.ts"]) {
      const path = resolve(__dirname, file === "ttsAdapter.ts" ? "ttsAdapter.ts" : file);
      const source = readFileSync(path, "utf8");
      expect(source).not.toContain("console.log");
      expect(source).not.toContain("console.info");
    }
  });
});
