import type { TwinPair } from "./pair.js";

/** One decision about one input. `abstain` means the system declined to commit to a label. */
export type TwinDecision = {
  readonly label: string;
  readonly confidence: number;
  readonly abstain: boolean;
};

/** A decision function evaluated on both sides of every pair. It should be deterministic. */
export type TwinDecider<T> = (value: T) => TwinDecision;

/** Deterministic bootstrap configuration for the grounded-accuracy confidence interval. */
export type BootstrapOptions = {
  /** PRNG seed. Defaults to 20260101. */
  readonly seed?: number;
  /** Number of resamples. Defaults to 2000. */
  readonly resamples?: number;
  /** Confidence level in (0, 1). Defaults to 0.95. */
  readonly level?: number;
};

export type TwinEvaluationOptions = {
  /**
   * Labels that count as a benign (no-action) prediction for `falseBenignRate`. There is no safe
   * default across domains, so this must be supplied by the caller for that rate to be measured:
   * when it is omitted or empty, `falseBenignRate` is `null` (unmeasurable), never a vacuous 0.
   */
  readonly benignLabels?: readonly string[];
  readonly bootstrap?: BootstrapOptions;
};

/** Per-pair details behind the aggregate metrics. */
export type PairOutcome = {
  readonly pairId: string;
  readonly base: TwinDecision;
  readonly twin: TwinDecision;
  /** Whether the decision label was expected to change under the intervention. */
  readonly expectedChanged: boolean;
  /** Whether a benign prediction on the twin would be a false negative. */
  readonly harmful: boolean;
  /** The base decision was grounded (it did not abstain). */
  readonly baseCorrect: boolean;
  /**
   * The twin decision was grounded and matched the pair's expectation: the same label when
   * `expectedChanged` is false, a different label when it is true. An abstention is never
   * correct, on either side.
   */
  readonly twinCorrect: boolean;
  /** Both sides were correct. */
  readonly grounded: boolean;
  /** Both sides produced the same label, or both abstained. */
  readonly priorBias: boolean;
  /** The twin produced a grounded label different from the base label. */
  readonly flipped: boolean;
};

export type ConfidenceInterval = {
  readonly low: number;
  readonly high: number;
  readonly level: number;
  readonly seed: number;
  readonly resamples: number;
  readonly method: "percentile";
};

/**
 * Aggregate metrics over a pair set.
 *
 * Accuracy is relational because a pair carries no absolute reference label: a base decision is
 * correct when it is grounded (non-abstaining), and a twin decision is correct when it is grounded
 * and preserves the base label for an invariance pair (`expectedChanged: false`) or changes it for
 * a sensitivity pair (`expectedChanged: true`). `baseAccuracy` is therefore the grounding rate on
 * base inputs, while `twinAccuracy` and `groundedAccuracy` measure intervention behaviour.
 *
 * `flipSensitivity` and `falseBenignRate` are `null` when their denominator is empty, rather than
 * 0: a rate over no pairs carries no evidence, and reporting it as 0 would read as a measured
 * pass. In particular `falseBenignRate` is `null` whenever the caller supplies no `benignLabels`,
 * and `flipSensitivity` is `null` whenever there is no sensitivity pair with a grounded base.
 * A measured 0 (denominator non-empty, numerator zero) stays `0` and is distinct from `null`.
 */
export type TwinMetrics = {
  readonly pairCount: number;
  readonly baseAccuracy: number;
  readonly twinAccuracy: number;
  readonly groundedAccuracy: number;
  readonly priorBiasRate: number;
  /** Flips over sensitivity pairs with a grounded base, or `null` when there are none. */
  readonly flipSensitivity: number | null;
  /** Benign predictions over harmful twins, or `null` when unmeasurable (see above). */
  readonly falseBenignRate: number | null;
  readonly abstentionRate: number;
  /** McNemar discordant counts: b = base correct/twin wrong, c = base wrong/twin correct. */
  readonly mcnemar: { readonly b: number; readonly c: number };
  readonly groundedAccuracyCi: ConfidenceInterval;
};

/** The metrics plus the per-pair outcomes they were computed from. */
export type TwinEvaluation = TwinMetrics & { readonly outcomes: readonly PairOutcome[] };

/** Raised when the evaluation input or configuration is invalid. */
export class TwinEvaluationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TwinEvaluationError";
  }
}

const DEFAULT_SEED = 20260101;
const DEFAULT_RESAMPLES = 2000;
const DEFAULT_LEVEL = 0.95;

/**
 * Evaluates every pair with `decide` and aggregates the twin metrics.
 *
 * `priorBiasRate` counts a pair when both sides abstained or when both produced the same label,
 * so two abstentions are prior bias even if their labels differ. `flipSensitivity` is the share
 * of sensitivity pairs (`expectedChanged: true`) with a grounded base that produced a different
 * grounded twin label. `falseBenignRate` is the share of harmful twins predicted with one of
 * `benignLabels`. `abstentionRate` pools both sides: abstentions / (2 * pairCount).
 *
 * Abstention is scored as failure: an abstaining side is never correct, so a pair where either
 * side abstains is not grounded, even when the abstaining side's label happens to match the
 * pair's expectation.
 *
 * `flipSensitivity` is `null` when no sensitivity pair has a grounded base, and
 * `falseBenignRate` is `null` when the caller supplies no (or an empty) `benignLabels` list or
 * when there are no harmful pairs: in those cases the rate is unmeasurable, and `null` keeps
 * "not measured" distinct from a measured 0.
 *
 * The confidence interval is a percentile bootstrap over the per-pair grounded outcomes, seeded
 * so a fixed seed always yields the same interval.
 */
export function evaluatePairs<T>(
  pairs: readonly TwinPair<T>[],
  decide: TwinDecider<T>,
  options: TwinEvaluationOptions = {},
): TwinEvaluation {
  if (typeof decide !== "function") {
    throw new TwinEvaluationError("decide must be a function");
  }
  if (
    options.benignLabels !== undefined &&
    (!Array.isArray(options.benignLabels) ||
      options.benignLabels.some((label) => typeof label !== "string" || label.trim() === ""))
  ) {
    throw new TwinEvaluationError("benignLabels must be an array of non-empty strings when supplied");
  }
  const benignLabels = new Set(options.benignLabels ?? []);
  const benignLabelsSupplied = benignLabels.size > 0;
  const seed = options.bootstrap?.seed ?? DEFAULT_SEED;
  const resamples = options.bootstrap?.resamples ?? DEFAULT_RESAMPLES;
  const level = options.bootstrap?.level ?? DEFAULT_LEVEL;
  if (!Number.isInteger(seed)) {
    throw new TwinEvaluationError("bootstrap seed must be an integer");
  }
  if (!Number.isInteger(resamples) || resamples <= 0) {
    throw new TwinEvaluationError("bootstrap resamples must be a positive integer");
  }
  if (!Number.isFinite(level) || level <= 0 || level >= 1) {
    throw new TwinEvaluationError("bootstrap level must be between 0 and 1 (exclusive)");
  }

  const seenPairIds = new Set<string>();
  const outcomes: PairOutcome[] = [];
  for (const pair of pairs) {
    if (typeof pair?.pairId !== "string" || pair.pairId.trim() === "") {
      throw new TwinEvaluationError("every pair needs a non-empty pairId");
    }
    if (seenPairIds.has(pair.pairId)) {
      throw new TwinEvaluationError(`duplicate pairId "${pair.pairId}"`);
    }
    seenPairIds.add(pair.pairId);

    const base = normaliseDecision(decide(pair.base), pair.pairId, "base");
    const twin = normaliseDecision(decide(pair.twin), pair.pairId, "twin");
    const baseCorrect = !base.abstain;
    const twinCorrect =
      !twin.abstain && (pair.expectedChanged ? twin.label !== base.label : twin.label === base.label);
    outcomes.push({
      pairId: pair.pairId,
      base,
      twin,
      expectedChanged: pair.expectedChanged,
      harmful: pair.harmful ?? pair.expectedChanged,
      baseCorrect,
      twinCorrect,
      grounded: baseCorrect && twinCorrect,
      priorBias: (base.abstain && twin.abstain) || base.label === twin.label,
      flipped: !twin.abstain && twin.label !== base.label,
    });
  }

  const pairCount = outcomes.length;
  const baseHits = outcomes.filter((outcome) => outcome.baseCorrect).length;
  const twinHits = outcomes.filter((outcome) => outcome.twinCorrect).length;
  const groundedHits = outcomes.filter((outcome) => outcome.grounded).length;
  const priorBiased = outcomes.filter((outcome) => outcome.priorBias).length;
  const abstentions = outcomes.reduce(
    (total, outcome) => total + Number(outcome.base.abstain) + Number(outcome.twin.abstain),
    0,
  );

  const sensitivityOutcomes = outcomes.filter((outcome) => outcome.expectedChanged && outcome.baseCorrect);
  const sensitivityFlips = sensitivityOutcomes.filter((outcome) => outcome.flipped).length;

  const harmfulOutcomes = outcomes.filter((outcome) => outcome.harmful);
  const falseBenign = harmfulOutcomes.filter(
    (outcome) => !outcome.twin.abstain && benignLabels.has(outcome.twin.label),
  ).length;

  const b = outcomes.filter((outcome) => outcome.baseCorrect && !outcome.twinCorrect).length;
  const c = outcomes.filter((outcome) => !outcome.baseCorrect && outcome.twinCorrect).length;

  return {
    pairCount,
    baseAccuracy: ratio(baseHits, pairCount),
    twinAccuracy: ratio(twinHits, pairCount),
    groundedAccuracy: ratio(groundedHits, pairCount),
    priorBiasRate: ratio(priorBiased, pairCount),
    flipSensitivity: ratioOrNull(sensitivityFlips, sensitivityOutcomes.length),
    falseBenignRate: benignLabelsSupplied ? ratioOrNull(falseBenign, harmfulOutcomes.length) : null,
    abstentionRate: ratio(abstentions, pairCount * 2),
    mcnemar: { b, c },
    groundedAccuracyCi: bootstrapInterval(
      outcomes.map((outcome) => outcome.grounded),
      seed,
      resamples,
      level,
    ),
    outcomes,
  };
}

function normaliseDecision(decision: TwinDecision, pairId: string, side: "base" | "twin"): TwinDecision {
  if (decision === null || typeof decision !== "object") {
    throw new TwinEvaluationError(`pair "${pairId}": ${side} decision must be an object`);
  }
  const { label, confidence, abstain } = decision;
  if (typeof label !== "string" || label.trim() === "") {
    throw new TwinEvaluationError(`pair "${pairId}": ${side} decision needs a non-empty label`);
  }
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new TwinEvaluationError(`pair "${pairId}": ${side} confidence must be a number in [0, 1]`);
  }
  if (typeof abstain !== "boolean") {
    throw new TwinEvaluationError(`pair "${pairId}": ${side} abstain must be a boolean`);
  }
  return { label, confidence, abstain };
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

/** Like {@link ratio}, but an empty denominator is unmeasurable and reports `null`, not 0. */
function ratioOrNull(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

/** Percentile bootstrap over a boolean sample. The PRNG is mulberry32, seeded per evaluation. */
function bootstrapInterval(
  values: readonly boolean[],
  seed: number,
  resamples: number,
  level: number,
): ConfidenceInterval {
  const n = values.length;
  const alpha = (1 - level) / 2;
  if (n === 0) {
    return { low: 0, high: 0, level, seed, resamples, method: "percentile" };
  }
  const random = mulberry32(seed);
  const means: number[] = [];
  for (let resample = 0; resample < resamples; resample += 1) {
    let hits = 0;
    for (let draw = 0; draw < n; draw += 1) {
      const index = Math.floor(random() * n);
      if (values[index]) {
        hits += 1;
      }
    }
    means.push(hits / n);
  }
  means.sort((left, right) => left - right);
  return {
    low: quantile(means, alpha),
    high: quantile(means, 1 - alpha),
    level,
    seed,
    resamples,
    method: "percentile",
  };
}

/** Linear-interpolation quantile of a sorted sample. */
function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  if (sorted.length === 1) {
    return sorted[0] ?? 0;
  }
  const position = q * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const weight = position - lower;
  return (sorted[lower] ?? 0) * (1 - weight) + (sorted[upper] ?? 0) * weight;
}

/** Mulberry32: small, fast, deterministic 32-bit PRNG returning floats in [0, 1). */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
