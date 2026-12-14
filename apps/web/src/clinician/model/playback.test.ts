import { describe, expect, it } from "vitest";
import { factMoments, factPlaybackWindow, playbackWindow, reachedEnd } from "./playback";

describe("playbackWindow", () => {
  it("converts a well-formed millisecond window to seconds", () => {
    expect(playbackWindow(4000, 9000)).toEqual({ startSeconds: 4, stopSeconds: 9 });
  });

  it("fails closed on an empty, negative or inverted window", () => {
    expect(playbackWindow(5000, 5000)).toBeNull();
    expect(playbackWindow(9000, 4000)).toBeNull();
    expect(playbackWindow(-1, 4000)).toBeNull();
  });

  it("fails closed when the window is not a number", () => {
    expect(playbackWindow(Number.NaN, 9000)).toBeNull();
    expect(playbackWindow(0, Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("reachedEnd", () => {
  const window = { startSeconds: 4, stopSeconds: 9 };

  it("is false before the end and true at or after it", () => {
    expect(reachedEnd(4, window)).toBe(false);
    expect(reachedEnd(8.99, window)).toBe(false);
    expect(reachedEnd(9, window)).toBe(true);
    expect(reachedEnd(10, window)).toBe(true);
  });
});

describe("factPlaybackWindow (X23 FactRow inline playback)", () => {
  it("derives the linked segment window even without a per-fact audio blob id", () => {
    expect(factPlaybackWindow({ evidenceRef: { audioStartMs: 1200, audioEndMs: 3400 } })).toEqual({
      startSeconds: 1.2,
      stopSeconds: 3.4,
    });
  });

  it("fails closed (plays nothing) for a missing, open-ended or inverted segment", () => {
    expect(factPlaybackWindow({})).toBeNull();
    expect(factPlaybackWindow({ evidenceRef: {} })).toBeNull();
    expect(factPlaybackWindow({ evidenceRef: { audioStartMs: 1200 } })).toBeNull();
    expect(factPlaybackWindow({ evidenceRef: { audioEndMs: 3400 } })).toBeNull();
    expect(factPlaybackWindow({ evidenceRef: { audioStartMs: 3400, audioEndMs: 1200 } })).toBeNull();
    expect(factPlaybackWindow({ evidenceRef: { audioStartMs: -1, audioEndMs: 3400 } })).toBeNull();
  });
});

describe("factMoments", () => {
  it("keeps only facts that carry both an audio blob and a time window", () => {
    const moments = factMoments([
      { id: "f1", key: "duration", evidenceRef: { audioBlobId: "b1", audioStartMs: 4000, audioEndMs: 9000 } },
      { id: "f2", key: "no-audio", evidenceRef: { audioStartMs: 0, audioEndMs: 1000 } },
      { id: "f3", key: "no-window", evidenceRef: { audioBlobId: "b1" } },
      { id: "f4", key: "no-evidence" },
    ]);
    expect(moments).toHaveLength(1);
    expect(moments[0]).toMatchObject({ factId: "f1", key: "duration", audioBlobId: "b1" });
    expect(moments[0]?.window).toEqual({ startSeconds: 4, stopSeconds: 9 });
  });
});
