// E6 prosody PR1 - tighten-only decision rules (research gate).
//
// Implements the rule shape in /root/E6-prosody-design-2026-12-13.md SS2.2:
//   T1 extreme + dysfluent co-occurrence (acoustic proxies only, SS1.2 F10)
//   T2 collapse pattern (low energy range + low rate + long max pause)
//   T3 volatility (pitch span extreme + energy range extreme)
//   T0 single-cue / invalid / suppressed -> no action (the default)
//
// Every rule needs co-occurrence + persistence (>= 2 consecutive windows,
// the design's sustained requirement) + validity. No single feature ever
// fires. A fired rule can only emit conservative tighten suggestions from
// the closed vocabulary below (slow_down / offer_pause / offer_human /
// simplify) or none. Output strings carry rule ids and reason codes only
// - never a per-person state label. This module never creates, clears,
// upgrades, downgrades or delays any other route; callers keep the design
// SS0 precedence stack above this module.
//
// TUNING REQUIRED: every theta below (except the persistence count and the
// voiced-fraction validity gate, which are stated in the design) is a
// CALIBRATION PLACEHOLDER. These numbers are NOT clinical thresholds, NOT
// field norms, and NOT frozen. They exist so the rule logic, persistence
// and suppression behaviour can be unit-tested on synthetic signals.
// Freeze real thetas on dev speakers only, per stratum, before any
// held-out use (design task P3); a frozen set is a new thresholds record,
// never a silent edit. tuningRequired stays true until then.

export const TIGHTEN_SCHEMA_VERSION = "PROSODY-TIGHTEN-1";
export const TIGHTEN_VERSION = "prosody-tighten-v1";

/** Closed output vocabulary for suggestions. "none" is the empty case. */
export const TIGHTEN_ACTIONS = Object.freeze([
  "slow_down",
  "offer_pause",
  "offer_human",
  "simplify",
]);

export const TUNING_REQUIRED = true;

// TUNING REQUIRED - calibration placeholders only (see header). Do not
// quote these numbers as thresholds for people, strata, or languages.
export const DEFAULT_TIGHTEN_THRESHOLDS = Object.freeze({
  tuningRequired: true,
  // Design-stated (SS2.2): sustained >= 2 consecutive valid segments.
  minConsecutiveWindows: 2,
  // Design-stated validity gate (SS1.2 F4), re-checked defensively here.
  minVoicedFraction: 0.5,
  // TUNING REQUIRED placeholders below.
  snrGateDb: 3, // [VERIFY] gate; known SNR at/above this is required to fire
  iqrSemitones: 6, // theta_IQR placeholder
  driftThirdsSemitones: 6, // theta_drift (thirds form) placeholder
  driftSemitonesPerSec: 2, // theta_drift (slope form) placeholder
  pauseRatio: 0.35, // theta_pause placeholder
  pseudoSyllableRateLowPerSec: 1.0, // theta_rate_lo placeholder
  pseudoSyllableRateHighPerSec: 6.0, // theta_rate_hi placeholder
  energyDynamicRangeDbMax: 6, // T2 collapse-band placeholder (at/below)
  collapseRateMaxPerSec: 1.5, // T2 lowest-band placeholder (at/below)
  maxPauseSec: 1.0, // theta_maxpause placeholder
  energyDynamicRangeDbHigh: 15, // T3 extreme-range placeholder (at/above)
});

export const TUNING_REQUIRED_THRESHOLDS = DEFAULT_TIGHTEN_THRESHOLDS;

const RULE_SUGGESTIONS = Object.freeze({
  T1: Object.freeze(["slow_down", "offer_pause", "offer_human", "simplify"]),
  T2: Object.freeze(["offer_pause", "offer_human", "simplify"]),
  T3: Object.freeze(["slow_down", "simplify"]),
});

const RULE_ORDER = ["T1", "T2", "T3"];

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function resolveThresholds(overrides = {}) {
  if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new TypeError("tighten thresholds must be an object when present");
  }
  const merged = { ...DEFAULT_TIGHTEN_THRESHOLDS, ...overrides, tuningRequired: TUNING_REQUIRED };
  if (!Number.isInteger(merged.minConsecutiveWindows) || merged.minConsecutiveWindows < 1) {
    throw new RangeError(`tighten: minConsecutiveWindows must be a positive integer, got ${merged.minConsecutiveWindows}`);
  }
  for (const key of [
    "minVoicedFraction",
    "snrGateDb",
    "iqrSemitones",
    "driftThirdsSemitones",
    "driftSemitonesPerSec",
    "pauseRatio",
    "pseudoSyllableRateLowPerSec",
    "pseudoSyllableRateHighPerSec",
    "energyDynamicRangeDbMax",
    "collapseRateMaxPerSec",
    "maxPauseSec",
    "energyDynamicRangeDbHigh",
  ]) {
    if (num(merged[key]) === null || (key !== "snrGateDb" && merged[key] < 0)) {
      throw new RangeError(`tighten: threshold ${key} must be a finite number >= 0, got ${merged[key]}`);
    }
  }
  if (merged.pseudoSyllableRateLowPerSec > merged.pseudoSyllableRateHighPerSec) {
    throw new RangeError("tighten: pseudoSyllableRateLowPerSec must be <= pseudoSyllableRateHighPerSec");
  }
  return Object.freeze(merged);
}

/**
 * Per-window rule cues and suppressors for one feature vector.
 *
 * A suppressed/invalid window has every cue false and lists its
 * suppressors; such a window also breaks a persistence run. Suppression
 * is fail-closed: missing/invalid validity, a caller-flagged overlap, an
 * unknown SNR, or a known SNR below the gate each suppress firing.
 *
 * @param {object|null} vector feature vector from features.mjs (or null
 *   for a missing segment; null breaks runs, it is not a throw)
 * @param {object} [thresholdOverrides]
 */
export function windowRuleCues(vector, thresholdOverrides = {}) {
  const thresholds = resolveThresholds(thresholdOverrides);
  const suppressors = [];
  let cues = { T1: false, T2: false, T3: false };
  const details = {
    pitchExtreme: false,
    pauseOrRate: false,
    collapseBand: false,
    volatilityBand: false,
  };

  if (vector === null || vector === undefined) {
    suppressors.push("missing_window");
  } else if (typeof vector !== "object" || Array.isArray(vector)) {
    throw new TypeError(`tighten window must be a feature-vector object or null, got ${typeof vector}`);
  } else {
    const valid = vector.featureValid === true || (vector.featureValid === undefined && vector.valid === true);
    if (!valid) suppressors.push("feature_invalid");
    if (vector.overlapFlag === true) suppressors.push("overlap_suppressed");
    const snr = num(vector.snrEstimateDb);
    if (vector.snrEstimateDb !== null && vector.snrEstimateDb !== undefined && snr === null) {
      suppressors.push("snr_unknown");
    } else if (snr === null) {
      suppressors.push("snr_unknown");
    } else if (snr < thresholds.snrGateDb) {
      suppressors.push("snr_below_gate");
    }
    const voicedFraction = num(vector.voicedFraction);
    if (voicedFraction === null || voicedFraction < thresholds.minVoicedFraction) {
      suppressors.push("insufficient_voiced_fraction");
    }

    if (suppressors.length === 0) {
      const iqr = num(vector.f0IqrSemitones);
      const driftThirds = num(vector.f0DriftThirdsSemitones);
      const driftSlope = num(vector.f0DriftSemitonesPerSec);
      const pauseRatio = num(vector.pauseRatio);
      const rate = num(vector.pseudoSyllableRatePerSec);
      const dynRange = num(vector.energyDynamicRangeDb);
      const maxPause = num(vector.maxPauseSec);

      details.pitchExtreme = (iqr !== null && iqr > thresholds.iqrSemitones)
        || (driftThirds !== null && Math.abs(driftThirds) > thresholds.driftThirdsSemitones)
        || (driftSlope !== null && Math.abs(driftSlope) > thresholds.driftSemitonesPerSec);
      details.pauseOrRate = (pauseRatio !== null && pauseRatio > thresholds.pauseRatio)
        || (rate !== null && (rate < thresholds.pseudoSyllableRateLowPerSec || rate > thresholds.pseudoSyllableRateHighPerSec));

      cues = {
        // T1: pitch extreme AND pause/rate cue in the SAME window.
        T1: details.pitchExtreme && details.pauseOrRate,
        // T2: low energy range AND low rate AND long max pause together.
        T2: dynRange !== null && dynRange <= thresholds.energyDynamicRangeDbMax
          && rate !== null && rate <= thresholds.collapseRateMaxPerSec
          && maxPause !== null && maxPause > thresholds.maxPauseSec,
        // T3: pitch span extreme AND energy range extreme together.
        T3: iqr !== null && iqr > thresholds.iqrSemitones
          && dynRange !== null && dynRange >= thresholds.energyDynamicRangeDbHigh,
      };
      details.collapseBand = cues.T2;
      details.volatilityBand = cues.T3;
    }
  }

  return {
    suppressed: suppressors.length > 0,
    suppressors,
    cues,
    details,
  };
}

/**
 * Evaluate an ordered sequence of consecutive feature windows.
 *
 * Persistence: a rule fires only if its cue holds in at least
 * minConsecutiveWindows (default 2) CONSECUTIVE windows. The longest such
 * run per rule is reported; rules are considered in T1, T2, T3 order and
 * the first persistent rule wins. A single cue, co-occurrence split across
 * windows, non-consecutive repeats, and any suppressed/invalid window all
 * abstain (T0: suggestions []).
 *
 * @param {Array<object|null>} windows feature vectors in time order
 * @param {object} [thresholdOverrides] partial thresholds (TUNING REQUIRED)
 * @returns {object} decision with suggestions drawn only from
 *   TIGHTEN_ACTIONS (empty array = none), plus diagnostics and the exact
 *   thresholds used. Diagnostic reason codes name rule/suppression
 *   mechanics only.
 */
export function evaluateTighten(windows, thresholdOverrides = {}) {
  const thresholds = resolveThresholds(thresholdOverrides);
  if (!Array.isArray(windows)) {
    throw new TypeError("tighten windows must be an array of feature vectors (or null segments)");
  }
  const perWindow = windows.map((w) => windowRuleCues(w, thresholds));

  const longestRun = {};
  for (const rule of RULE_ORDER) {
    let best = 0;
    let run = 0;
    for (const entry of perWindow) {
      run = entry.cues[rule] ? run + 1 : 0;
      if (run > best) best = run;
    }
    longestRun[rule] = best;
  }

  let firedRule = null;
  for (const rule of RULE_ORDER) {
    if (longestRun[rule] >= thresholds.minConsecutiveWindows) {
      firedRule = rule;
      break;
    }
  }

  const suggestions = firedRule === null ? [] : [...RULE_SUGGESTIONS[firedRule]];
  const reasons = [];
  if (windows.length === 0) {
    reasons.push("no_windows");
  } else if (firedRule !== null) {
    reasons.push("persistent_cooccurrence");
  } else if (perWindow.some((entry) => entry.cues.T1 || entry.cues.T2 || entry.cues.T3)) {
    reasons.push("insufficient_persistence");
  } else if (perWindow.every((entry) => entry.suppressed)) {
    reasons.push("all_windows_suppressed");
  } else {
    reasons.push("no_cooccurrence");
  }

  return {
    schemaVersion: TIGHTEN_SCHEMA_VERSION,
    tightenVersion: TIGHTEN_VERSION,
    tuningRequired: TUNING_REQUIRED,
    thresholds: { ...thresholds },
    windowsConsidered: windows.length,
    action: suggestions.length === 0 ? "none" : suggestions[0],
    suggestions,
    firedRule,
    longestRunByRule: longestRun,
    minConsecutiveWindows: thresholds.minConsecutiveWindows,
    reasons,
    perWindow,
  };
}

export const evaluateTightenWindows = evaluateTighten;
