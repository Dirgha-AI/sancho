import { describe, expect, it } from "vitest";
import { estimateSpeechDurationMs, pickBestVoice, resolveSpeechLocale, type VoiceLike } from "./tts";

describe("bilingual tts helpers", () => {
  it("maps Hindi, Hinglish, Tamil, and English tags to regional speech locales", () => {
    expect(resolveSpeechLocale("hi")).toBe("hi-IN");
    expect(resolveSpeechLocale("hi-Latn")).toBe("hi-IN");
    expect(resolveSpeechLocale("ta")).toBe("ta-IN");
    expect(resolveSpeechLocale("en")).toBe("en-IN");
  });

  it("picks the preferred Hindi voice and never falls back to an English voice for Hindi", () => {
    const voices: VoiceLike[] = [
      { lang: "en-US", name: "Samantha", localService: true },
      { lang: "hi-IN", name: "Hindi Generic", localService: true },
      { lang: "hi-IN", name: "Google हिन्दी", localService: false },
    ];
    expect(pickBestVoice(voices, "hi-IN")?.name).toBe("Google हिन्दी");

    const englishOnly: VoiceLike[] = [{ lang: "en-US", name: "Samantha", localService: true }];
    expect(pickBestVoice(englishOnly, "hi-IN")).toBeNull();
  });

  it("clamps fallback reading duration cleanly", () => {
    expect(estimateSpeechDurationMs("हाँ")).toBe(1100);
    expect(estimateSpeechDurationMs("word ".repeat(30))).toBe(4200);
  });
});
