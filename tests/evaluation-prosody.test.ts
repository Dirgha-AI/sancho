import { describe, expect, it } from "vitest";
import {
  decodeWav,
  extractFeatures,
  extractFeaturesFromWavBuffer,
} from "../evaluation/prosody/features.mjs";
import {
  DEFAULT_TIGHTEN_THRESHOLDS,
  TIGHTEN_ACTIONS,
  TUNING_REQUIRED,
  TUNING_REQUIRED_THRESHOLDS,
  evaluateTighten,
  windowRuleCues,
} from "../evaluation/prosody/tighten.mjs";

// E6 prosody PR1 tests (evaluation/prosody/). All audio is synthesized
// in-test as 16-bit PCM mono WAV (sine bursts with known pitch/rate/
// pauses, deterministic noise bursts). These fixtures pin deterministic
// DSP behaviour and the tighten-only rule logic (co-occurrence +
// persistence + validity, suggestions-only output). Synthetic/espeak
// signals are not acted human audio and prove nothing about people.

const SR = 16000;

type Seg = {
  kind: "tone" | "silence" | "noise";
  dur: number;
  freq?: number;
  sweepTo?: number;
  amp?: number;
  envelope?: "trap" | "hann" | "none";
};

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Phase-continuous signal builder: freq steps/sweeps click-free. */
function buildSignal(segments: Seg[], sr = SR): Float32Array {
  const total = segments.reduce((acc, s) => acc + Math.round(s.dur * sr), 0);
  const out = new Float32Array(total);
  const rng = mulberry32(42);
  let phase = 0;
  let cursor = 0;
  for (const seg of segments) {
    const n = Math.round(seg.dur * sr);
    const amp = seg.amp ?? 0.5;
    for (let i = 0; i < n; i += 1) {
      if (seg.kind === "silence") continue;
      const frac = n === 0 ? 0 : i / n;
      let env = 1;
      const kind = seg.envelope ?? "trap";
      if (kind === "hann") {
        env = 0.5 - 0.5 * Math.cos(2 * Math.PI * frac);
      } else if (kind === "trap") {
        const r = Math.min(1, Math.min(i, n - 1 - i) / (0.005 * sr));
        env = r >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, r));
      }
      if (seg.kind === "noise") {
        out[cursor + i] = amp * env * (rng() * 2 - 1);
      } else {
        const f = (seg.freq ?? 180) + ((seg.sweepTo ?? seg.freq ?? 180) - (seg.freq ?? 180)) * frac;
        out[cursor + i] = amp * env * Math.sin(phase);
        phase += (2 * Math.PI * f) / sr;
      }
    }
    cursor += n;
  }
  return out;
}

/** Minimal 16-bit PCM mono WAV encoder (independent of the decoder). */
function encodeWav(samples: Float32Array, sr = SR, channels = 1): Buffer {
  const dataBytes = samples.length * 2 * channels;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2 * channels, 28);
  buf.writeUInt16LE(2 * channels, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const v = Math.max(-32768, Math.min(32767, Math.round(clamped * 32768)));
    for (let c = 0; c < channels; c += 1) buf.writeInt16LE(v, 44 + (i * channels + c) * 2);
  }
  return buf;
}

function featuresOf(segments: Seg[], sr = SR): any {
  return extractFeaturesFromWavBuffer(encodeWav(buildSignal(segments, sr), sr));
}

function burstPattern(
  count: number,
  burstSec: number,
  gapSec: number,
  make: (i: number) => Seg,
  leadTrailSec = 0.3,
): Seg[] {
  const segs: Seg[] = [{ kind: "silence", dur: leadTrailSec }];
  for (let i = 0; i < count; i += 1) {
    segs.push(make(i));
    if (i < count - 1) segs.push({ kind: "silence", dur: gapSec });
  }
  segs.push({ kind: "silence", dur: leadTrailSec });
  return segs;
}

describe("prosody features: known synthetic signals", () => {
  it("steady 200 Hz sine: pitch, ZCR, RMS and near-zero drift within tolerance", () => {
    const v = featuresOf([{ kind: "tone", freq: 200, dur: 4 }]);
    expect(v.schemaVersion).toBe("PROSODY-FEATURES-1");
    expect(v.featureValid).toBe(true);
    expect(v.validityReasons).toEqual([]);
    expect(v.f0MedianHz).toBeGreaterThan(197);
    expect(v.f0MedianHz).toBeLessThan(203);
    expect(v.f0IqrSemitones).toBeLessThan(0.5);
    expect(Math.abs(v.f0DriftThirdsSemitones)).toBeLessThan(0.5);
    expect(Math.abs(v.f0DriftSemitonesPerSec)).toBeLessThan(0.2);
    expect(v.f0RoughnessProxy).toBeLessThan(0.02);
    expect(v.shimmerProxy).toBeLessThan(0.05);
    // Theory: 2 crossings/cycle -> 2*200/16000 = 0.025 (frame edges eat ~1).
    expect(v.zeroCrossingRate).toBeGreaterThan(0.021);
    expect(v.zeroCrossingRate).toBeLessThan(0.028);
    // amp 0.5 sine RMS = 0.5/sqrt(2) = -9.03 dBFS.
    expect(v.rmsDbfs).toBeGreaterThan(-10.1);
    expect(v.rmsDbfs).toBeLessThan(-8);
    expect(v.energyDynamicRangeDb).toBeLessThan(1);
    expect(v.voicedFraction).toBeGreaterThan(0.9);
    expect(v.pauseRatio).toBe(0);
  });

  it("pitch step 120 -> 240 Hz: IQR and drift thirds recover the 12 st step", () => {
    const v = featuresOf([
      { kind: "tone", freq: 120, dur: 2, envelope: "none" },
      { kind: "tone", freq: 240, dur: 2, envelope: "none" },
    ]);
    expect(v.featureValid).toBe(true);
    expect(v.f0IqrSemitones).toBeGreaterThan(8);
    expect(v.f0DriftThirdsSemitones).toBeGreaterThan(8);
    expect(v.f0DriftSemitonesPerSec).toBeGreaterThan(2);
    expect(v.f0MedianHz).toBeGreaterThan(110);
    expect(v.f0MedianHz).toBeLessThan(260);
  });

  it("linear sweep 100 -> 200 Hz: median ~150 Hz, positive drift", () => {
    const v = featuresOf([{ kind: "tone", freq: 100, sweepTo: 200, dur: 4, envelope: "none" }]);
    expect(v.f0MedianHz).toBeGreaterThan(142);
    expect(v.f0MedianHz).toBeLessThan(158);
    expect(v.f0DriftThirdsSemitones).toBeGreaterThan(5);
    expect(v.f0DriftThirdsSemitones).toBeLessThan(10);
    expect(v.f0DriftSemitonesPerSec).toBeGreaterThan(1.5);
  });

  it("known bursts/pauses: pause ratio, long pauses, pseudo-syllable rate", () => {
    // 6 bursts x 0.30 s at 180 Hz, internal gaps 0.25 s, lead/trail 0.3 s
    // (lead/trail excluded from the span by design). Ideal internal
    // pauseRatio = 5*0.25 / (6*0.30 + 5*0.25) = 0.41; speechSec runs a
    // little long (25 ms windows spill into gaps), hence tolerance.
    const v = featuresOf(burstPattern(6, 0.3, 0.25, () => ({ kind: "tone", freq: 180, dur: 0.3 })));
    expect(v.featureValid).toBe(true);
    expect(v.f0MedianHz).toBeGreaterThan(176);
    expect(v.f0MedianHz).toBeLessThan(184);
    expect(v.pauseRatio).toBeGreaterThan(0.34);
    expect(v.pauseRatio).toBeLessThan(0.48);
    expect(v.longPauseCount).toBe(5);
    expect(v.maxPauseSec).toBeGreaterThan(0.19);
    expect(v.maxPauseSec).toBeLessThan(0.31);
    expect(v.medianLongPauseSec).toBeGreaterThan(0.19);
    expect(v.medianLongPauseSec).toBeLessThan(0.31);
    expect(v.pseudoSyllableCount).toBe(6);
    expect(v.pseudoSyllableRatePerSec).toBeGreaterThan(2.6);
    expect(v.pseudoSyllableRatePerSec).toBeLessThan(3.9);
    // Digital-silence noise floor: capped SNR estimate is high, not null.
    expect(v.snrEstimateDb).not.toBeNull();
    expect(v.snrEstimateDb).toBeGreaterThanOrEqual(20);
    expect(v.voicedFraction).toBeGreaterThan(0.8);
  });

  it("hann-windowed bursts: one envelope peak per burst", () => {
    const v = featuresOf(burstPattern(6, 0.3, 0.25, () => ({ kind: "tone", freq: 180, dur: 0.3, envelope: "hann" })));
    expect(v.pseudoSyllableCount).toBe(6);
    expect(v.f0MedianHz).toBeGreaterThan(176);
    expect(v.f0MedianHz).toBeLessThan(184);
  });

  it("two-level signal: speech-frame energy percentiles and dynamic range", () => {
    const v = featuresOf([
      { kind: "tone", freq: 200, dur: 2, envelope: "none", amp: 0.5 },
      { kind: "tone", freq: 200, dur: 2, envelope: "none", amp: 0.125 },
    ]);
    // 12 dB level step -> P90-P10 over speech frames near 12 dB.
    expect(v.energyDynamicRangeDb).toBeGreaterThan(8);
    expect(v.energyDynamicRangeDb).toBeLessThan(16);
    const p = v.rmsPercentilesDbfs;
    expect(p.p10).toBeLessThanOrEqual(p.p50);
    expect(p.p50).toBeLessThanOrEqual(p.p90);
    expect(p.p90 - p.p10).toBeCloseTo(v.energyDynamicRangeDb, 9);
  });

  it("non-16k rate (22050 Hz, espeak-native): pitch recovered, rate reported", () => {
    const v = featuresOf([{ kind: "tone", freq: 200, dur: 3.5 }], 22050);
    expect(v.sampleRate).toBe(22050);
    expect(v.featureValid).toBe(true);
    expect(v.f0MedianHz).toBeGreaterThan(196);
    expect(v.f0MedianHz).toBeLessThan(204);
  });

  it("extraction is deterministic: same WAV bytes -> identical vector", () => {
    const wav = encodeWav(buildSignal([{ kind: "tone", freq: 170, dur: 3.5 }]));
    expect(extractFeaturesFromWavBuffer(wav)).toEqual(extractFeaturesFromWavBuffer(wav));
  });

  it("declared sample API: extractFeatures validates its inputs loudly", () => {
    expect(() => extractFeatures(new Float32Array([0, 1, 2]), 4000)).toThrow(/sampleRate/);
    expect(() => extractFeatures(new Float32Array([Number.NaN]), SR)).toThrow(/not finite|sample/);
  });
});

describe("prosody features: validity gates abstain, never guess", () => {
  it("silent file: invalid with silent reason, impossible stats are null", () => {
    const v = featuresOf([{ kind: "silence", dur: 4 }]);
    expect(v.featureValid).toBe(false);
    expect(v.validityReasons).toContain("silent");
    expect(v.speechFrameCount).toBe(0);
    expect(v.voicedFraction).toBeNull();
    expect(v.f0MedianHz).toBeNull();
    expect(v.f0IqrSemitones).toBeNull();
    expect(v.pauseRatio).toBeNull();
    expect(v.pseudoSyllableRatePerSec).toBeNull();
    expect(v.rmsDbfs).toBeNull();
    expect(v.rmsPercentilesDbfs.p50).toBeNull();
  });

  it("too-short file: invalid (too_short) even though pitch is describable", () => {
    const v = featuresOf([{ kind: "tone", freq: 200, dur: 1 }]);
    expect(v.featureValid).toBe(false);
    expect(v.validityReasons).toContain("too_short");
    expect(v.f0MedianHz).toBeGreaterThan(195);
    expect(v.f0MedianHz).toBeLessThan(205);
  });

  it("clipped file (over-range sine clamped at full scale): invalid", () => {
    const v = featuresOf([{ kind: "tone", freq: 200, dur: 4, amp: 1.8, envelope: "none" }]);
    expect(v.featureValid).toBe(false);
    expect(v.validityReasons).toContain("clipped");
    expect(v.clippedFraction).toBeGreaterThan(0.1);
  });

  it("unvoiced noise bursts: pitch absent (null), low voiced fraction", () => {
    const v = featuresOf(burstPattern(6, 0.3, 0.25, () => ({ kind: "noise", dur: 0.3 })));
    expect(v.featureValid).toBe(false);
    expect(v.validityReasons).toContain("low_voiced_fraction");
    expect(v.voicedFraction).toBeLessThan(0.3);
    expect(v.f0MedianHz).toBeNull();
    expect(v.f0IqrSemitones).toBeNull();
    expect(v.zeroCrossingRate).toBeGreaterThan(0.15);
  });

  it("WAV decoding rejects non-PCM16-mono loudly (never coerces)", () => {
    const samples = buildSignal([{ kind: "tone", freq: 200, dur: 0.5 }]);
    const stereo = encodeWav(samples, SR, 2);
    expect(() => decodeWav(stereo)).toThrow(/mono/);

    const bits8 = Buffer.from(encodeWav(samples));
    bits8.writeUInt16LE(8, 34);
    expect(() => decodeWav(bits8)).toThrow(/16-bit/);

    const floatFmt = Buffer.from(encodeWav(samples));
    floatFmt.writeUInt16LE(3, 20);
    expect(() => decodeWav(floatFmt)).toThrow(/PCM/);

    expect(() => decodeWav(Buffer.from("not a wav file at all........"))).toThrow(/RIFF|too small/);
    expect(() => extractFeaturesFromWavBuffer(Buffer.from("junk"))).toThrow();
  });
});

// ---------------------------------------------------------------------------
// Tighten rules. Base vector = a valid, neutral segment; overrides tilt
// single cues. Every theta is a TUNING REQUIRED placeholder (see module).
// ---------------------------------------------------------------------------

function vec(overrides: Record<string, unknown> = {}): any {
  return {
    schemaVersion: "PROSODY-FEATURES-1",
    featureValid: true,
    valid: true,
    validityReasons: [],
    voicedFraction: 0.9,
    snrEstimateDb: 20,
    overlapFlag: false,
    f0MedianHz: 150,
    f0IqrSemitones: 2,
    f0P90P10Semitones: 4,
    f0DriftThirdsSemitones: 0.5,
    f0DriftSemitonesPerSec: 0.2,
    pauseRatio: 0.15,
    pseudoSyllableRatePerSec: 3.5,
    maxPauseSec: 0.3,
    energyDynamicRangeDb: 8,
    ...overrides,
  };
}

const T1_CUE = { f0IqrSemitones: 10, pauseRatio: 0.5 };
const T2_CUE = { energyDynamicRangeDb: 2, pseudoSyllableRatePerSec: 1.0, maxPauseSec: 2.0 };
const T3_CUE = { f0IqrSemitones: 10, energyDynamicRangeDb: 20 };

describe("tighten rules: co-occurrence + persistence, single cues abstain", () => {
  it("neutral windows: no suggestion (T0 default)", () => {
    const d: any = evaluateTighten([vec(), vec()]);
    expect(d.suggestions).toEqual([]);
    expect(d.action).toBe("none");
    expect(d.firedRule).toBeNull();
    expect(d.reasons).toContain("no_cooccurrence");
    expect(d.tuningRequired).toBe(true);
  });

  it("T1: pitch-extreme AND pause cue together, 2 consecutive windows -> fires", () => {
    const d: any = evaluateTighten([vec(T1_CUE), vec(T1_CUE)]);
    expect(d.firedRule).toBe("T1");
    expect(d.suggestions).toEqual(["slow_down", "offer_pause", "offer_human", "simplify"]);
    expect(d.action).toBe("slow_down");
    expect(d.longestRunByRule.T1).toBe(2);
  });

  it("one window only: persistence fails -> abstains", () => {
    const d: any = evaluateTighten([vec(T1_CUE)]);
    expect(d.suggestions).toEqual([]);
    expect(d.reasons).toContain("insufficient_persistence");
  });

  it("pitch extreme alone (no pause/rate cue) x2 -> abstains (single cue)", () => {
    const d: any = evaluateTighten([
      vec({ f0IqrSemitones: 10 }),
      vec({ f0IqrSemitones: 10 }),
    ]);
    expect(d.suggestions).toEqual([]);
  });

  it("pause cue alone x2 -> abstains (single cue)", () => {
    const d: any = evaluateTighten([
      vec({ pauseRatio: 0.6 }),
      vec({ pauseRatio: 0.6 }),
    ]);
    expect(d.suggestions).toEqual([]);
  });

  it("co-occurrence split across windows (extreme, then pause) -> abstains", () => {
    const d: any = evaluateTighten([
      vec({ f0IqrSemitones: 10 }),
      vec({ pauseRatio: 0.6 }),
    ]);
    expect(d.suggestions).toEqual([]);
  });

  it("non-consecutive repeats broken by a neutral window -> abstains", () => {
    const d: any = evaluateTighten([vec(T1_CUE), vec(), vec(T1_CUE)]);
    expect(d.suggestions).toEqual([]);
    expect(d.longestRunByRule.T1).toBe(1);
  });

  it("an invalid window breaks persistence; a later run of 2 still fires", () => {
    const broken: any = evaluateTighten([vec(T1_CUE), vec({ featureValid: false, valid: false }), vec(T1_CUE)]);
    expect(broken.suggestions).toEqual([]);
    const repaired: any = evaluateTighten([
      vec(T1_CUE),
      vec({ featureValid: false, valid: false }),
      vec(T1_CUE),
      vec(T1_CUE),
    ]);
    expect(repaired.firedRule).toBe("T1");
  });

  it("T1 via drift + fast rate (no IQR extreme): fires", () => {
    const cue = { f0DriftThirdsSemitones: 8, pseudoSyllableRatePerSec: 8 };
    const d: any = evaluateTighten([vec(cue), vec(cue)]);
    expect(d.firedRule).toBe("T1");
  });

  it("T1 via slow rate outside the band + IQR extreme: fires", () => {
    const cue = { f0IqrSemitones: 8, pseudoSyllableRatePerSec: 0.5 };
    const d: any = evaluateTighten([vec(cue), vec(cue)]);
    expect(d.firedRule).toBe("T1");
  });

  it("T2 collapse band (all three together) x2 -> offer/simplify suggestions", () => {
    const d: any = evaluateTighten([vec(T2_CUE), vec(T2_CUE)]);
    expect(d.firedRule).toBe("T2");
    expect(d.suggestions).toEqual(["offer_pause", "offer_human", "simplify"]);
  });

  it("T2 without a long max pause -> abstains", () => {
    const cue = { ...T2_CUE, maxPauseSec: 0.5 };
    const d: any = evaluateTighten([vec(cue), vec(cue)]);
    expect(d.suggestions).toEqual([]);
  });

  it("T3 volatility (IQR extreme + energy range extreme) x2 -> slow/simplify", () => {
    const d: any = evaluateTighten([vec(T3_CUE), vec(T3_CUE)]);
    expect(d.firedRule).toBe("T3");
    expect(d.suggestions).toEqual(["slow_down", "simplify"]);
  });
});

describe("tighten suppressors fail closed", () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ["known SNR below gate", { snrEstimateDb: 0 }],
    ["unknown SNR (null)", { snrEstimateDb: null }],
    ["overlap flagged by caller", { overlapFlag: true }],
    ["feature-invalid window", { featureValid: false, valid: false }],
  ];
  for (const [label, extra] of cases) {
    it(`T1 cue x2 with ${label} -> abstains`, () => {
      const w = vec({ ...T1_CUE, ...extra });
      const d: any = evaluateTighten([w, { ...w }]);
      expect(d.suggestions).toEqual([]);
      expect(d.firedRule).toBeNull();
    });
  }

  it("windowRuleCues reports suppressors and nulls every cue when suppressed", () => {
    const cues: any = windowRuleCues(vec({ ...T1_CUE, snrEstimateDb: 1 }));
    expect(cues.suppressed).toBe(true);
    expect(cues.suppressors).toContain("snr_below_gate");
    expect(cues.cues).toEqual({ T1: false, T2: false, T3: false });
    const missing: any = windowRuleCues(null);
    expect(missing.suppressors).toContain("missing_window");
  });
});

describe("tighten thresholds are TUNING REQUIRED placeholders", () => {
  it("defaults carry tuningRequired and the design persistence count of 2", () => {
    expect(TUNING_REQUIRED).toBe(true);
    expect(TUNING_REQUIRED_THRESHOLDS.tuningRequired).toBe(true);
    expect(DEFAULT_TIGHTEN_THRESHOLDS.minConsecutiveWindows).toBe(2);
    expect(DEFAULT_TIGHTEN_THRESHOLDS.minVoicedFraction).toBe(0.5);
  });

  it("custom thresholds are honoured and echoed in the decision", () => {
    const strict: any = evaluateTighten([vec(T1_CUE), vec(T1_CUE)], { iqrSemitones: 20 });
    expect(strict.suggestions).toEqual([]);
    expect(strict.thresholds.iqrSemitones).toBe(20);
    expect(strict.thresholds.tuningRequired).toBe(true);

    const need3: any = evaluateTighten([vec(T1_CUE), vec(T1_CUE)], { minConsecutiveWindows: 3 });
    expect(need3.suggestions).toEqual([]);
    const three: any = evaluateTighten(
      [vec(T1_CUE), vec(T1_CUE), vec(T1_CUE)],
      { minConsecutiveWindows: 3 },
    );
    expect(three.firedRule).toBe("T1");
  });

  it("malformed inputs throw loudly", () => {
    expect(() => evaluateTighten("nope" as any)).toThrow(/array/);
    expect(() => evaluateTighten([42] as any)).toThrow(/feature-vector/);
    expect(() => evaluateTighten([], { minConsecutiveWindows: 0 })).toThrow(/minConsecutiveWindows/);
  });

  it("empty window list -> none with no_windows reason", () => {
    const d: any = evaluateTighten([]);
    expect(d.suggestions).toEqual([]);
    expect(d.windowsConsidered).toBe(0);
    expect(d.reasons).toContain("no_windows");
  });
});

describe("tighten output vocabulary: suggestions only, no state labels", () => {
  function collectStrings(value: unknown, out: string[] = []): string[] {
    if (typeof value === "string") out.push(value);
    else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
    else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out.push(k);
        collectStrings(v, out);
      }
    }
    return out;
  }

  it("every emitted string avoids state-label vocabulary; suggestions stay in the closed set", () => {
    const decisions: any[] = [
      evaluateTighten([vec(), vec()]),
      evaluateTighten([vec(T1_CUE), vec(T1_CUE)]),
      evaluateTighten([vec(T2_CUE), vec(T2_CUE)]),
      evaluateTighten([vec(T3_CUE), vec(T3_CUE)]),
      evaluateTighten([vec({ ...T1_CUE, snrEstimateDb: null }), vec({ ...T1_CUE, snrEstimateDb: null })]),
      evaluateTighten([]),
    ];
    const forbidden = /\b(sad|sadness|sorrow|grief|anxious|anxiety|fear|scared|frightened|angry|anger|frustrated|frustration|happy|happiness|joy|excited|excitement|depressed|depression|distress|distressed|mood|emotion|emotions|emotional|calm|worried|worry)\b/i;
    for (const d of decisions) {
      for (const s of d.suggestions) expect(TIGHTEN_ACTIONS).toContain(s);
      expect(["none", ...TIGHTEN_ACTIONS]).toContain(d.action);
      for (const str of collectStrings(d)) {
        expect(str).not.toMatch(forbidden);
      }
    }
  });
});

describe("extractor + tighten integration on synthetic WAV", () => {
  it("wide pitch span + long pauses, sustained x2 -> T1 suggestions", () => {
    // Alternating 120/240 Hz bursts with 0.5 s gaps: extracted IQR ~12 st
    // and pauseRatio ~0.41 (both past the placeholder thetas).
    const v = featuresOf([
      { kind: "silence", dur: 0.2 },
      { kind: "tone", freq: 120, dur: 0.5 },
      { kind: "silence", dur: 0.5 },
      { kind: "tone", freq: 240, dur: 0.5 },
      { kind: "silence", dur: 0.5 },
      { kind: "tone", freq: 120, dur: 0.5 },
      { kind: "silence", dur: 0.5 },
      { kind: "tone", freq: 240, dur: 0.5 },
      { kind: "silence", dur: 0.2 },
    ]);
    expect(v.featureValid).toBe(true);
    expect(v.f0IqrSemitones).toBeGreaterThan(6);
    expect(v.pauseRatio).toBeGreaterThan(0.35);
    const d: any = evaluateTighten([v, v]);
    expect(d.firedRule).toBe("T1");
    expect(d.suggestions).toContain("offer_pause");
  });

  it("single extracted extreme window alone -> abstains (persistence)", () => {
    const v = featuresOf([
      { kind: "tone", freq: 120, dur: 2, envelope: "none" },
      { kind: "tone", freq: 240, dur: 2, envelope: "none" },
    ]);
    expect(v.f0IqrSemitones).toBeGreaterThan(8);
    const d: any = evaluateTighten([v]);
    expect(d.suggestions).toEqual([]);
  });

  it("regular steady bursts x2 -> abstains", () => {
    const v = featuresOf(burstPattern(6, 0.4, 0.15, () => ({ kind: "tone", freq: 180, dur: 0.4 }), 0.2));
    expect(v.featureValid).toBe(true);
    const d: any = evaluateTighten([v, v]);
    expect(d.suggestions).toEqual([]);
    expect(d.firedRule).toBeNull();
  });
});
