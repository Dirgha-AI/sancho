import { describe, expect, it } from "vitest";
import {
  applyDeviceProfile,
  classifyDevice,
  degradationFor,
  evaluateStartupBudget,
  motionDuration,
  readDeviceSignals,
  startupBudget,
} from "./device-profile";

describe("classifyDevice", () => {
  it("treats data-saver, 2G, 2 GiB or 2 cores as low-end", () => {
    expect(classifyDevice({ saveData: true })).toBe("low");
    expect(classifyDevice({ effectiveType: "2g" })).toBe("low");
    expect(classifyDevice({ deviceMemoryGb: 2 })).toBe("low");
    expect(classifyDevice({ hardwareConcurrency: 2 })).toBe("low");
  });

  it("treats unknown signals as balanced, never high", () => {
    expect(classifyDevice({})).toBe("balanced");
  });

  it("only calls a device high when memory and cores both say so", () => {
    expect(classifyDevice({ deviceMemoryGb: 8, hardwareConcurrency: 8 })).toBe("high");
    expect(classifyDevice({ deviceMemoryGb: 8, hardwareConcurrency: 4 })).toBe("balanced");
    expect(classifyDevice({ deviceMemoryGb: 4, hardwareConcurrency: 8 })).toBe("balanced");
  });
});

describe("degradationFor", () => {
  it("keeps one upload in flight and no motion on a low-end device", () => {
    const plan = degradationFor("low", { deviceMemoryGb: 2 });
    expect(plan).toMatchObject({
      profile: "low",
      reduceMotion: true,
      animateMascot: false,
      preloadVoice: false,
      maxUploadConcurrency: 1,
      caseHistoryLimit: 50,
      reason: "low-memory",
    });
  });

  it("honours the reduced-motion preference on any profile", () => {
    expect(degradationFor("high", { prefersReducedMotion: true })).toMatchObject({ reduceMotion: true, animateMascot: false });
  });

  it("scales resources up on a high-end device without changing safety", () => {
    expect(degradationFor("high")).toMatchObject({ reduceMotion: false, maxUploadConcurrency: 3, caseHistoryLimit: 500 });
  });

  it("names the signal that caused the low-end path", () => {
    expect(degradationFor("low", { saveData: true }).reason).toBe("data-saver");
    expect(degradationFor("low", { hardwareConcurrency: 1 }).reason).toBe("few-cores");
  });
});

describe("startup budget", () => {
  it("passes metrics inside the low-end budget", () => {
    expect(evaluateStartupBudget({ loadMs: 3500, lcpMs: 2000, jsHeapBytes: 40 * 1024 * 1024 }, startupBudget("low"))).toEqual([]);
  });

  it("reports each metric over budget", () => {
    const problems = evaluateStartupBudget({ loadMs: 5000, lcpMs: 4000, jsHeapBytes: 100 * 1024 * 1024 }, startupBudget("low"));
    expect(problems).toHaveLength(3);
    expect(problems.join(" ")).toMatch(/load/);
  });

  it("skips metrics the caller cannot measure and rejects invalid ones", () => {
    expect(evaluateStartupBudget({}, startupBudget("balanced"))).toEqual([]);
    expect(evaluateStartupBudget({ loadMs: Number.NaN }, startupBudget("balanced"))[0]).toMatch(/invalid/);
  });
});

describe("motionDuration", () => {
  it("returns zero when motion is reduced", () => {
    expect(motionDuration(220, { reduceMotion: true })).toBe(0);
    expect(motionDuration(220, { reduceMotion: false })).toBe(220);
  });
});

describe("readDeviceSignals", () => {
  it("reads what the browser exposes and tolerates what it does not", () => {
    const signals = readDeviceSignals(
      { deviceMemory: 4, hardwareConcurrency: 8, connection: { saveData: false, effectiveType: "4g" } },
      (query) => ({ matches: query.includes("reduced-motion") }),
    );
    expect(signals).toEqual({
      deviceMemoryGb: 4,
      hardwareConcurrency: 8,
      saveData: false,
      effectiveType: "4g",
      prefersReducedMotion: true,
    });
    expect(readDeviceSignals(undefined)).toMatchObject({ deviceMemoryGb: undefined, prefersReducedMotion: undefined });
  });
});

describe("applyDeviceProfile", () => {
  it("publishes the profile and motion decision as data attributes", () => {
    const attributes: Record<string, string> = {};
    applyDeviceProfile({ setAttribute: (name, value) => { attributes[name] = value; } }, degradationFor("low"));
    expect(attributes).toEqual({ "data-device-profile": "low", "data-reduced-motion": "true" });
  });
});
