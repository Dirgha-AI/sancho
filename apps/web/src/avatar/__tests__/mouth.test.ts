import { describe, expect, it } from "vitest";
import { amplitudeToMouth, mapHeadAudioViseme, nextBlinkDelayMs, shouldRenderFrame } from "../mouth";

describe("avatar mouth logic", () => {
  it("maps HeadAudio names and unknown names", () => {
    expect(mapHeadAudioViseme("viseme_O")).toBe("round");
    expect(mapHeadAudioViseme("unknown")).toBe("rest");
  });
  it("uses the RMS threshold", () => {
    expect(amplitudeToMouth(0.05)).toBe("open");
    expect(amplitudeToMouth(Number.NaN)).toBe("closed");
  });
  it("keeps blink delays in the configured range", () => {
    expect(nextBlinkDelayMs(() => 0)).toBe(2000);
    expect(nextBlinkDelayMs(() => 0.5)).toBe(4000);
  });
  it("limits animation frames to thirty per second", () => {
    expect(shouldRenderFrame(0, null)).toBe(true);
    expect(shouldRenderFrame(20, 0)).toBe(false);
    expect(shouldRenderFrame(34, 0)).toBe(true);
  });
});
