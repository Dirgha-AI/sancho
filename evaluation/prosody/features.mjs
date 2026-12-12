// E6 prosody PR1 - deterministic PCM feature extraction (research gate).
//
// Stdlib-only (node:fs for the CLI file read; no npm / Python deps, no
// librosa). Implements the v1 feature definitions in
// /root/E6-prosody-design-2026-12-13.md SS1.2 on 16-bit PCM mono WAV:
// RMS energy + percentiles, zero-crossing rate, pause ratio (adaptive
// energy threshold), pseudo-syllable rate (energy-envelope peaks), and an
// F0 estimate per voiced frame via normalised autocorrelation with
// unvoiced handling. Pitch statistics are speaker-relative (semitones vs
// the segment median). F8/F9 are named f0RoughnessProxy / shimmerProxy -
// frame-track proxies, explicitly NOT clinical jitter/shimmer.
//
// Validity is part of the feature vector: too-short / silent / clipped /
// insufficient-voiced segments carry featureValid=false plus reason codes,
// and impossible statistics are null - never guessed. An SNR estimate is
// only emitted when clearly-below-threshold (noise) frames exist to
// measure it from; otherwise snrEstimateDb is null (unknown), and the
// tighten engine fails closed on unknown SNR.
//
// This module emits measurements of a waveform only. It emits no labels
// about a person, no scores about a person, and no capability claim.
// Nothing here is wired into product code; thresholds that need corpus
// calibration are marked TUNING REQUIRED (design SS2.2 / task P3).
//
// Audio formats (recording protocol /root/E6-recording-protocol-2026-12-12.md
// SS2.2/SS3.3): analysis input is the DERIVED scored form, 16-bit mono WAV
// (48 kHz masters are 24-bit in the vault and are NOT accepted here -
// convert in the vault pipeline first), or 16 kHz telephony/class audio.
// Any sample rate >= 8000 Hz is framed natively (25 ms / 10 ms scales with
// the rate); only 16-bit PCM mono is decoded, anything else throws loudly.
//
// CLI: node evaluation/prosody/features.mjs <file.wav> [...]
//   Prints a JSON array, one feature vector per file (with `source` added).
//   Exit 0 = vectors emitted (invalid vectors are data, still exit 0);
//   exit 1 = unreadable/unsupported file or usage error, nothing printed.

import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const FEATURES_SCHEMA_VERSION = "PROSODY-FEATURES-1";
export const EXTRACTOR_VERSION = "prosody-features-v1";

/** Framing/algorithm constants from design SS1.1-1.2. */
export const FRAMING = Object.freeze({
  windowMs: 25,
  hopMs: 10,
  f0MinHz: 60,
  f0MaxHz: 400,
});

// TUNING REQUIRED (validity gates): the 3 s / 1 s / 0.5 voiced-fraction
// gates are the design's T0/F4 abstain gates (SS1.2 F4, SS2.2 T0). The
// clipped-fraction cap and the absolute speech floor are calibration
// placeholders (the floor echoes the protocol room-tone criterion, SS2.3);
// none of them is a clinical threshold. Freeze final values on dev
// speakers only (design task P3), never on held-out audio.
export const VALIDITY_GATES = Object.freeze({
  minDurationSec: 3,
  minVoicedSec: 1,
  minVoicedFraction: 0.5,
  clippedFractionMax: 0.001, // TUNING REQUIRED placeholder
  speechFloorDbfs: -50, // TUNING REQUIRED placeholder (protocol SS2.3 echo)
  snrGateDb: 3, // TUNING REQUIRED placeholder [VERIFY] (design SS2.2 ~3 dB)
});

// TUNING REQUIRED (pitch voicing): normalised-autocorrelation peak needed
// to call a frame voiced; adaptive speech threshold is peak-20 dB.
const VOICED_CORR_MIN = 0.6;
const SPEECH_BELOW_PEAK_DB = 20;
const DB_FLOOR = -90; // stands in for zero-RMS frames in dB statistics
const SNR_CAP_DB = 60;
const MIN_VOICED_FRAMES_FOR_PITCH = 5;

// ---------------------------------------------------------------------------
// Small deterministic statistics helpers (linear-interpolation percentiles)
// ---------------------------------------------------------------------------

function sortedFinite(values) {
  return values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
}

function percentileSorted(sorted, p) {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo];
  const frac = rank - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

function percentile(values, p) {
  return percentileSorted(sortedFinite(values), p);
}

function median(values) {
  return percentile(values, 50);
}

function dbFromRMS(rms) {
  return rms > 0 ? 20 * Math.log10(rms) : null;
}

function dbFloored(rms) {
  const db = dbFromRMS(rms);
  return db === null ? DB_FLOOR : Math.max(db, DB_FLOOR);
}

// ---------------------------------------------------------------------------
// WAV decoding: 16-bit PCM mono only, stdlib chunk parsing
// ---------------------------------------------------------------------------

/**
 * Decode a 16-bit PCM mono WAV Buffer into float samples in [-1, 1).
 * @param {Buffer|Uint8Array} input
 * @returns {{sampleRate:number, channels:1, bitsPerSample:16, audioFormat:1,
 *   samples:Float32Array, durationSec:number}}
 * @throws {TypeError|Error} loudly on anything that is not PCM16 mono WAV
 *   (stereo, 8/24-bit, float, truncated, not RIFF/WAVE).
 */
export function decodeWav(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input ?? []);
  if (buf.length < 44) {
    throw new TypeError(`WAV too small (${buf.length} bytes): not a 16-bit PCM mono WAV`);
  }
  const riff = buf.toString("ascii", 0, 4);
  const wave = buf.toString("ascii", 8, 12);
  if (riff !== "RIFF" || wave !== "WAVE") {
    throw new TypeError(`not a RIFF/WAVE file (header ${JSON.stringify(riff)}/${JSON.stringify(wave)})`);
  }

  let fmt = null;
  let dataChunk = null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    const bodyEnd = bodyStart + size;
    if (bodyEnd > buf.length) {
      throw new Error(`WAV chunk ${JSON.stringify(id)} truncated: declares ${size} bytes at offset ${bodyStart}, file has ${buf.length}`);
    }
    if (id === "fmt ") {
      if (size < 16) throw new Error(`WAV fmt chunk too small (${size} bytes)`);
      fmt = {
        audioFormat: buf.readUInt16LE(bodyStart),
        channels: buf.readUInt16LE(bodyStart + 2),
        sampleRate: buf.readUInt32LE(bodyStart + 4),
        bitsPerSample: buf.readUInt16LE(bodyStart + 14),
      };
    } else if (id === "data") {
      dataChunk = { start: bodyStart, size };
    }
    // Chunks are word-aligned: odd sizes carry one pad byte.
    offset = bodyEnd + (size % 2 === 1 ? 1 : 0);
  }
  if (fmt === null) throw new Error("WAV has no fmt chunk");
  if (dataChunk === null) throw new Error("WAV has no data chunk");
  if (fmt.audioFormat !== 1) {
    throw new TypeError(`unsupported WAV format code ${fmt.audioFormat}: only PCM (1) is accepted`);
  }
  if (fmt.channels !== 1) {
    throw new TypeError(`unsupported WAV channels ${fmt.channels}: only mono (1) is accepted`);
  }
  if (fmt.bitsPerSample !== 16) {
    throw new TypeError(`unsupported WAV bitsPerSample ${fmt.bitsPerSample}: only 16-bit PCM is accepted`);
  }
  if (!Number.isInteger(fmt.sampleRate) || fmt.sampleRate < 8000) {
    throw new TypeError(`unsupported WAV sampleRate ${fmt.sampleRate}: need integer >= 8000 Hz`);
  }
  if (dataChunk.size % 2 !== 0) {
    throw new Error(`WAV data chunk size ${dataChunk.size} is odd for 16-bit PCM`);
  }

  const frameCount = dataChunk.size / 2;
  const samples = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    samples[i] = buf.readInt16LE(dataChunk.start + i * 2) / 32768;
  }
  return {
    sampleRate: fmt.sampleRate,
    channels: 1,
    bitsPerSample: 16,
    audioFormat: 1,
    samples,
    durationSec: frameCount / fmt.sampleRate,
  };
}

export const decodeWavPcm16Mono = decodeWav;

// ---------------------------------------------------------------------------
// Pitch: normalised autocorrelation, first strong local peak, parabolic pad
// ---------------------------------------------------------------------------

function estimateF0(frame, sampleRate) {
  const n = frame.length;
  const minLag = Math.max(2, Math.floor(sampleRate / FRAMING.f0MaxHz));
  const maxLag = Math.min(n - 2, Math.ceil(sampleRate / FRAMING.f0MinHz));
  if (maxLag <= minLag) return null;

  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i += 1) prefix[i + 1] = prefix[i] + frame[i] * frame[i];
  const energyBetween = (a, b) => prefix[b] - prefix[a];

  const corr = new Float64Array(maxLag + 2); // index by lag; lag 0 unused
  let globalMax = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let num = 0;
    const limit = n - lag;
    for (let i = 0; i < limit; i += 1) num += frame[i] * frame[i + lag];
    const den = Math.sqrt(energyBetween(0, limit) * energyBetween(lag, n));
    const value = den > 0 ? num / den : 0;
    corr[lag] = value;
    if (value > globalMax) globalMax = value;
  }
  if (!(globalMax >= VOICED_CORR_MIN)) return null;

  const strongEnough = Math.max(VOICED_CORR_MIN, 0.9 * globalMax);
  let bestLag = null;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    const left = lag === minLag ? -Infinity : corr[lag - 1];
    const right = lag === maxLag ? -Infinity : corr[lag + 1];
    if (corr[lag] >= left && corr[lag] >= right && corr[lag] >= strongEnough) {
      bestLag = lag;
      break;
    }
  }
  if (bestLag === null) {
    // No qualifying local peak survived: take the plain argmax.
    bestLag = minLag;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      if (corr[lag] > corr[bestLag]) bestLag = lag;
    }
  }

  let period = bestLag;
  if (bestLag > 0 && bestLag < corr.length - 1) {
    const a = corr[bestLag - 1];
    const b = corr[bestLag];
    const c = corr[bestLag + 1];
    const denom = a - 2 * b + c;
    if (denom !== 0) {
      let delta = (0.5 * (a - c)) / denom;
      if (delta > 0.5) delta = 0.5;
      if (delta < -0.5) delta = -0.5;
      period = bestLag + delta;
    }
  }
  if (!(period > 0)) return null;
  const f0 = sampleRate / period;
  if (!Number.isFinite(f0) || f0 < FRAMING.f0MinHz * 0.9 || f0 > FRAMING.f0MaxHz * 1.1) return null;
  return f0;
}

// ---------------------------------------------------------------------------
// Feature extraction over float samples
// ---------------------------------------------------------------------------

/**
 * Extract one per-file feature vector from mono float samples in [-1, 1].
 * @param {ArrayLike<number>} samplesInput
 * @param {number} sampleRate Hz (>= 8000)
 * @param {{overlapFlag?: boolean}} [options] overlapFlag is caller-supplied
 *   (second-speaker/VAD evidence from outside this mono-PCM extractor);
 *   it is carried through, never inferred here. Default false.
 * @returns {object} feature vector (see module header / README)
 */
export function extractFeatures(samplesInput, sampleRate, options = {}) {
  if (!Number.isInteger(sampleRate) || sampleRate < 8000) {
    throw new TypeError(`sampleRate must be an integer >= 8000, got ${sampleRate}`);
  }
  const samples = samplesInput instanceof Float32Array ? samplesInput : Float32Array.from(samplesInput ?? []);
  const overlapFlag = options.overlapFlag === true;
  const durationSec = samples.length / sampleRate;

  // Whole-file energy / clipping / peak (exact sample counts).
  let sumSq = 0;
  let peak = 0;
  let clippedCount = 0;
  const clipLevel = 32767 / 32768;
  for (let i = 0; i < samples.length; i += 1) {
    const x = samples[i];
    if (!Number.isFinite(x)) throw new TypeError(`sample ${i} is not finite`);
    sumSq += x * x;
    const ax = Math.abs(x);
    if (ax > peak) peak = ax;
    if (ax >= clipLevel) clippedCount += 1;
  }
  const clippedFraction = samples.length === 0 ? null : clippedCount / samples.length;
  const rmsOverall = samples.length === 0 ? 0 : Math.sqrt(sumSq / samples.length);

  // Framing: 25 ms window, 10 ms hop at the native rate (design SS1.2).
  const frameLen = Math.max(1, Math.round((FRAMING.windowMs / 1000) * sampleRate));
  const hop = Math.max(1, Math.round((FRAMING.hopMs / 1000) * sampleRate));
  const hopSec = hop / sampleRate;
  const frameStarts = [];
  for (let s = 0; s + frameLen <= samples.length; s += hop) frameStarts.push(s);
  const frameCount = frameStarts.length;

  const frameRms = new Float64Array(frameCount);
  const frameDb = new Float64Array(frameCount);
  const frameDbFloored = new Float64Array(frameCount);
  const frameZcr = new Float64Array(frameCount);
  for (let f = 0; f < frameCount; f += 1) {
    const start = frameStarts[f];
    let ss = 0;
    let crossings = 0;
    let lastSign = 0;
    for (let i = 0; i < frameLen; i += 1) {
      const x = samples[start + i];
      ss += x * x;
      // Zero-aware sign tracking: a crossing through an exact-zero sample
      // (common after 16-bit quantisation) still counts once.
      const sign = x > 0 ? 1 : x < 0 ? -1 : 0;
      if (sign !== 0) {
        if (lastSign !== 0 && sign !== lastSign) crossings += 1;
        lastSign = sign;
      }
    }
    const rms = Math.sqrt(ss / frameLen);
    frameRms[f] = rms;
    frameDb[f] = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
    frameDbFloored[f] = dbFloored(rms);
    frameZcr[f] = crossings / frameLen;
  }

  // Adaptive speech threshold (design F6/F7): 20 dB below the P90 frame
  // level, never below the absolute floor placeholder. P90 uses floored
  // dB so digital silence reads as DB_FLOOR, not -Infinity.
  const p90All = frameCount === 0 ? null : percentile(Array.from(frameDbFloored), 90);
  const thresholdDb = p90All === null
    ? VALIDITY_GATES.speechFloorDbfs
    : Math.max(VALIDITY_GATES.speechFloorDbfs, p90All - SPEECH_BELOW_PEAK_DB);

  const isSpeech = new Array(frameCount).fill(false);
  let speechFrameCount = 0;
  let firstSpeech = -1;
  let lastSpeech = -1;
  for (let f = 0; f < frameCount; f += 1) {
    if (frameDb[f] >= thresholdDb) {
      isSpeech[f] = true;
      speechFrameCount += 1;
      if (firstSpeech === -1) firstSpeech = f;
      lastSpeech = f;
    }
  }

  // Voiced frames: speech frames carrying an autocorrelation pitch.
  const rawF0 = new Array(frameCount).fill(null);
  for (let f = 0; f < frameCount; f += 1) {
    if (!isSpeech[f]) continue;
    rawF0[f] = estimateF0(samples.subarray(frameStarts[f], frameStarts[f] + frameLen), sampleRate);
  }
  const rawVoicedCount = rawF0.filter((v) => v !== null).length;

  // 5-frame median filter (design F2 note), then drop isolated spikes that
  // jump > 6 semitones from BOTH voiced neighbours (octave-error guard).
  const filteredF0 = new Array(frameCount).fill(null);
  for (let f = 0; f < frameCount; f += 1) {
    if (rawF0[f] === null) continue;
    const neighbours = [];
    for (let k = f - 2; k <= f + 2; k += 1) {
      if (k >= 0 && k < frameCount && rawF0[k] !== null) neighbours.push(rawF0[k]);
    }
    filteredF0[f] = median(neighbours);
  }
  const f0ByFrame = [...filteredF0];
  for (let f = 0; f < frameCount; f += 1) {
    if (filteredF0[f] === null) continue;
    const prev = f > 0 ? filteredF0[f - 1] : null;
    const next = f + 1 < frameCount ? filteredF0[f + 1] : null;
    if (prev !== null && next !== null) {
      const st = (a, b) => Math.abs(12 * Math.log2(a / b));
      if (st(filteredF0[f], prev) > 6 && st(filteredF0[f], next) > 6) f0ByFrame[f] = null;
    }
  }
  const voicedIdx = [];
  for (let f = 0; f < frameCount; f += 1) if (f0ByFrame[f] !== null) voicedIdx.push(f);
  const voicedFrameCount = voicedIdx.length;

  const speechSec = speechFrameCount * hopSec;
  const voicedSec = voicedFrameCount * hopSec;
  const voicedFraction = speechFrameCount === 0 ? null : voicedFrameCount / speechFrameCount;

  // SNR estimate: median speech-frame level minus median level of frames
  // at least 10 dB below the speech threshold. Null (unknown) unless at
  // least 5% (and >= 10) such noise frames exist - never guessed.
  let snrEstimateDb = null;
  {
    const speechDbs = [];
    const noiseDbs = [];
    for (let f = 0; f < frameCount; f += 1) {
      if (isSpeech[f]) speechDbs.push(frameDbFloored[f]);
      else if (frameDbFloored[f] <= thresholdDb - 10) noiseDbs.push(frameDbFloored[f]);
    }
    if (speechDbs.length > 0 && noiseDbs.length >= Math.max(10, Math.ceil(0.05 * frameCount))) {
      const speechLevel = median(speechDbs);
      const noiseLevel = median(noiseDbs);
      if (speechLevel !== null && noiseLevel !== null) {
        snrEstimateDb = Math.min(SNR_CAP_DB, speechLevel - noiseLevel);
      }
    }
  }

  // Pause statistics inside the speech span only (leading/trailing out).
  let pauseRatio = null;
  let internalPauseCount = 0;
  let longPauseCount = 0;
  let medianLongPauseSec = null;
  let maxPauseSec = null;
  if (firstSpeech !== -1) {
    const spanFrames = lastSpeech - firstSpeech + 1;
    let speechInSpan = 0;
    for (let f = firstSpeech; f <= lastSpeech; f += 1) if (isSpeech[f]) speechInSpan += 1;
    pauseRatio = spanFrames === 0 ? null : (spanFrames - speechInSpan) / spanFrames;

    const pauseDurations = [];
    let run = 0;
    for (let f = firstSpeech; f <= lastSpeech; f += 1) {
      if (isSpeech[f]) {
        if (run > 0) { pauseDurations.push(run * hopSec); run = 0; }
      } else {
        run += 1;
      }
    }
    if (run > 0) pauseDurations.push(run * hopSec);
    internalPauseCount = pauseDurations.length;
    const longPauses = pauseDurations.filter((d) => d >= 0.2);
    longPauseCount = longPauses.length;
    medianLongPauseSec = longPauses.length === 0 ? null : median(longPauses);
    maxPauseSec = pauseDurations.length === 0 ? null : Math.max(...pauseDurations);
  }

  // Pseudo-syllable peaks (design F5): local maxima of the smoothed
  // envelope, >= 6 dB above the local floor, >= 80 ms apart. Smoothing
  // is an 11-frame (110 ms at 10 ms hop) mean of linear frame RMS.
  // The >= 6 dB test is topographic prominence within +-500 ms: the
  // peak must stand >= 6 dB above the higher of the two surrounding
  // valleys (each valley searched until higher ground or the window
  // edge). A plain "above the +-500 ms minimum" test would count
  // cycle-alignment ripple on a flat burst plateau as extra peaks;
  // prominence collapses a plateau to its single highest ripple peak
  // while keeping syllables separated by real valleys. Candidates must
  // also be the maximum over +-40 ms, with 80 ms greedy spacing.
  const smoothedDb = new Float64Array(frameCount);
  const smoothHalf = 5;
  for (let f = 0; f < frameCount; f += 1) {
    let sum = 0;
    let count = 0;
    for (let k = f - smoothHalf; k <= f + smoothHalf; k += 1) {
      if (k >= 0 && k < frameCount) { sum += frameRms[k]; count += 1; }
    }
    smoothedDb[f] = dbFloored(count === 0 ? 0 : sum / count);
  }
  let pseudoSyllableCount = 0;
  if (firstSpeech !== -1) {
    const candidates = [];
    const floorHalfWindow = Math.max(1, Math.round(0.5 / hopSec));
    const peakHalfWindow = Math.max(1, Math.round(0.04 / hopSec));
    for (let f = firstSpeech; f <= lastSpeech; f += 1) {
      if (!isSpeech[f]) continue; // a flat silence plateau is not a peak
      let isPeak = true;
      for (let k = Math.max(0, f - peakHalfWindow); k <= Math.min(frameCount - 1, f + peakHalfWindow); k += 1) {
        if (smoothedDb[k] > smoothedDb[f]) { isPeak = false; break; }
      }
      if (isPeak) candidates.push(f);
    }
    // Collapse contiguous candidate runs (a tied plateau qualifies at
    // every frame) to one representative each: the run's median frame.
    // Without this, plateau frames exactly 80 ms apart each pass
    // prominence against the surrounding silence and double-count. The
    // median (not the earliest) frame is used so a long plateau's
    // representative sits where both surrounding valleys are in range.
    const representativeFrames = [];
    let runStart = 0;
    for (let i = 1; i <= candidates.length; i += 1) {
      if (i === candidates.length || candidates[i] - candidates[i - 1] > 2) {
        const run = candidates.slice(runStart, i);
        representativeFrames.push(run[Math.floor(run.length / 2)]);
        runStart = i;
      }
    }
    representativeFrames.sort((a, b) => (smoothedDb[b] - smoothedDb[a]) || (a - b));
    const minGapFrames = Math.max(1, Math.round(0.08 / hopSec));
    const accepted = [];
    const valleyFloor = (from, dir) => {
      let floor = smoothedDb[from];
      for (let k = from + dir; k >= 0 && k < frameCount && Math.abs(k - from) <= floorHalfWindow; k += dir) {
        if (smoothedDb[k] > smoothedDb[from]) break;
        if (smoothedDb[k] < floor) floor = smoothedDb[k];
      }
      return floor;
    };
    for (const f of representativeFrames) {
      if (accepted.some((g) => Math.abs(g - f) < minGapFrames)) continue;
      const prominence = smoothedDb[f] - Math.max(valleyFloor(f, -1), valleyFloor(f, 1));
      if (prominence >= 6) accepted.push(f);
    }
    pseudoSyllableCount = accepted.length;
  }
  const pseudoSyllableRatePerSec = speechSec > 0 ? pseudoSyllableCount / speechSec : null;

  // Voiced runs (merge gaps <= 3 frames = 30 ms), reported per phonation sec.
  let voicedRunCount = 0;
  for (let i = 0; i < voicedIdx.length; i += 1) {
    if (i === 0 || voicedIdx[i] - voicedIdx[i - 1] > 4) voicedRunCount += 1;
  }
  const voicedRunsPerSec = speechSec > 0 ? voicedRunCount / speechSec : null;

  // Speech-frame energy percentiles + dynamic range + ZCR (speech frames).
  const speechDbs = [];
  const speechZcrs = [];
  for (let f = 0; f < frameCount; f += 1) {
    if (!isSpeech[f]) continue;
    speechDbs.push(frameDb[f]);
    speechZcrs.push(frameZcr[f]);
  }
  const sortedSpeechDbs = sortedFinite(speechDbs);
  const rmsPercentilesDbfs = {
    p10: percentileSorted(sortedSpeechDbs, 10),
    p25: percentileSorted(sortedSpeechDbs, 25),
    p50: percentileSorted(sortedSpeechDbs, 50),
    p75: percentileSorted(sortedSpeechDbs, 75),
    p90: percentileSorted(sortedSpeechDbs, 90),
  };
  const energyDynamicRangeDb = sortedSpeechDbs.length >= 2
    && rmsPercentilesDbfs.p10 !== null && rmsPercentilesDbfs.p90 !== null
    ? rmsPercentilesDbfs.p90 - rmsPercentilesDbfs.p10
    : null;
  const zeroCrossingRate = speechZcrs.length === 0 ? null : speechZcrs.reduce((a, b) => a + b, 0) / speechZcrs.length;

  // Pitch statistics over cleaned voiced frames. Nulls below the minimum
  // voiced-frame count: a median of 1-2 frames would be a guess dressed
  // as a measurement.
  let f0MedianHz = null;
  let f0IqrSemitones = null;
  let f0P90P10Semitones = null;
  let f0DriftSemitonesPerSec = null;
  let f0DriftThirdsSemitones = null;
  let f0RoughnessProxy = null;
  let shimmerProxy = null;
  if (voicedFrameCount >= MIN_VOICED_FRAMES_FOR_PITCH) {
    const voicedHz = voicedIdx.map((f) => f0ByFrame[f]);
    f0MedianHz = median(voicedHz);
    if (f0MedianHz !== null && f0MedianHz > 0) {
      const stValues = voicedHz.map((hz) => 12 * Math.log2(hz / f0MedianHz));
      const sortedSt = sortedFinite(stValues);
      const p25 = percentileSorted(sortedSt, 25);
      const p75 = percentileSorted(sortedSt, 75);
      const p10 = percentileSorted(sortedSt, 10);
      const p90 = percentileSorted(sortedSt, 90);
      f0IqrSemitones = p25 !== null && p75 !== null ? p75 - p25 : null;
      f0P90P10Semitones = p10 !== null && p90 !== null ? p90 - p10 : null;

      // Drift (a): least-squares slope of st vs time (st/s).
      if (voicedIdx.length >= 2) {
        const times = voicedIdx.map((f) => (frameStarts[f] + frameLen / 2) / sampleRate);
        const tMean = times.reduce((a, b) => a + b, 0) / times.length;
        const sMean = stValues.reduce((a, b) => a + b, 0) / stValues.length;
        let num = 0;
        let den = 0;
        for (let i = 0; i < times.length; i += 1) {
          num += (times[i] - tMean) * (stValues[i] - sMean);
          den += (times[i] - tMean) * (times[i] - tMean);
        }
        f0DriftSemitonesPerSec = den > 0 ? num / den : null;
      }
      // Drift (b): median of last third minus median of first third (st).
      if (voicedIdx.length >= 3) {
        const third = Math.max(1, Math.floor(stValues.length / 3));
        const firstThird = median(stValues.slice(0, third));
        const lastThird = median(stValues.slice(stValues.length - third));
        f0DriftThirdsSemitones = firstThird !== null && lastThird !== null ? lastThird - firstThird : null;
      }
    }
    // Frame-track roughness proxies (design F8/F9): consecutive voiced
    // frames only (adjacent frame indices), period/amplitude relative diffs.
    const periodDiffs = [];
    const ampDiffs = [];
    for (let i = 1; i < voicedIdx.length; i += 1) {
      if (voicedIdx[i] - voicedIdx[i - 1] !== 1) continue;
      const tPrev = 1 / f0ByFrame[voicedIdx[i - 1]];
      const tCurr = 1 / f0ByFrame[voicedIdx[i]];
      if (tPrev > 0) periodDiffs.push(Math.abs(tCurr - tPrev) / tPrev);
      const rPrev = frameRms[voicedIdx[i - 1]];
      const rCurr = frameRms[voicedIdx[i]];
      if (rPrev > 0) ampDiffs.push(Math.abs(rCurr - rPrev) / rPrev);
    }
    f0RoughnessProxy = periodDiffs.length === 0 ? null : median(periodDiffs);
    shimmerProxy = ampDiffs.length === 0 ? null : median(ampDiffs);
  }

  // Validity reasons (deterministic order). featureValid is false iff any
  // reason is present; the tighten engine must abstain on such vectors.
  // Unknown SNR (null) does NOT invalidate the descriptive features, but
  // the tighten rules require a known SNR at/above the gate (fail-closed).
  const validityReasons = [];
  if (durationSec < VALIDITY_GATES.minDurationSec) validityReasons.push("too_short");
  if (speechFrameCount === 0) validityReasons.push("silent");
  if (clippedFraction !== null && clippedFraction > VALIDITY_GATES.clippedFractionMax) {
    validityReasons.push("clipped");
  }
  if (voicedSec < VALIDITY_GATES.minVoicedSec) validityReasons.push("insufficient_voiced_seconds");
  if (voicedFraction !== null && voicedFraction < VALIDITY_GATES.minVoicedFraction) {
    validityReasons.push("low_voiced_fraction");
  }
  if (snrEstimateDb !== null && snrEstimateDb < VALIDITY_GATES.snrGateDb) {
    validityReasons.push("low_snr_estimate");
  }

  const featureValid = validityReasons.length === 0;
  return {
    schemaVersion: FEATURES_SCHEMA_VERSION,
    extractorVersion: EXTRACTOR_VERSION,
    sampleRate,
    durationSec,
    valid: featureValid,
    featureValid,
    validityReasons,
    clippedFraction,
    peakDbfs: peak > 0 ? 20 * Math.log10(peak) : null,
    rmsDbfs: dbFromRMS(rmsOverall),
    frameCount,
    speechFrameCount,
    voicedFrameCount,
    voicedFramesBeforeCleaning: rawVoicedCount,
    speechSec,
    phonationSec: speechSec,
    voicedSec,
    voicedFraction,
    snrEstimateDb,
    overlapFlag,
    rmsPercentilesDbfs,
    energyDynamicRangeDb,
    zeroCrossingRate,
    pauseRatio,
    internalPauseCount,
    longPauseCount,
    medianLongPauseSec,
    maxPauseSec,
    pseudoSyllableCount,
    pseudoSyllableRatePerSec,
    voicedRunCount,
    voicedRunsPerSec,
    f0MedianHz,
    f0IqrSemitones,
    f0P90P10Semitones,
    f0DriftSemitonesPerSec,
    f0DriftThirdsSemitones,
    f0RoughnessProxy,
    shimmerProxy,
  };
}

export const extractFeaturesFromSamples = extractFeatures;

/** Extract a feature vector from a 16-bit PCM mono WAV Buffer. */
export function extractFeaturesFromWavBuffer(buffer, options = {}) {
  const decoded = decodeWav(buffer);
  return extractFeatures(decoded.samples, decoded.sampleRate, options);
}

/** Extract a feature vector from a WAV file path (CLI/research helper). */
export function extractFeaturesFromWavFile(filePath, options = {}) {
  return extractFeaturesFromWavBuffer(readFileSync(filePath), options);
}

// ---------------------------------------------------------------------------
// CLI: node evaluation/prosody/features.mjs <file.wav> [...]
// ---------------------------------------------------------------------------

const USAGE = "usage: prosody-features <file.wav> [file.wav ...]";

export function runCli(argv) {
  const files = argv.slice(2);
  if (files.length === 0) throw new Error(`at least one WAV file is required\n${USAGE}`);
  const out = files.map((file) => {
    const vector = extractFeaturesFromWavFile(path.resolve(file));
    return { source: file, ...vector };
  });
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runCli(process.argv);
  } catch (error) {
    process.stderr.write(`prosody-features: ${error.message}\n`);
    process.exit(1);
  }
}
