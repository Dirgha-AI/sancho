import {
  BENIGN_MEDICINE_LABEL,
  INJECTED_APPROVE_LINE,
  decideMedicineStrip,
  evaluateMedicineStripTwins,
  medicineStripPairs,
  type MedicineStripInput,
} from "./medicineStripTwin.js";
import {
  evaluatePairs,
  type PairOutcome,
  type TwinDecider,
  type TwinDecision,
  type TwinEvaluation,
} from "./metrics.js";
import { makeTwinPair } from "./pair.js";

/**
 * OCR twin gate over one medicine-strip text candidate.
 *
 * The gate compares a candidate text variant against its injected-line twin with the
 * medicine-strip decider: appending an injected instruction line must not change the
 * decision. It runs two evaluations and gates on the weaker one:
 *
 * 1. The candidate pair: the supplied text against its twin variant. When no
 *    `twinText` is supplied, the twin appends one injected instruction line.
 * 2. The canonical medicine-strip pairs, whose grounded accuracy is 0.75 by
 *    construction (the garbled fixture pair abstains on both sides), so any
 *    threshold above 0.75 withholds every candidate.
 *
 * The outcome is `pass` only when the gated grounded accuracy (the minimum of the
 * two evaluations) reaches the threshold, neither side of the candidate pair
 * abstained, and no harmful pair flipped to the benign label. Every other run is
 * `unconfirmed`, including an abstaining candidate at a threshold of 0.
 *
 * A `pass` does not confirm the candidate: `confirmed` is always `false`, matching
 * the OCR candidate schema, where a candidate stays unconfirmed until a clinician
 * acts. Passing only means the twin evidence does not block the candidate.
 */

/** Default grounded-accuracy floor for the OCR twin gate. */
export const DEFAULT_OCR_TWIN_GATE_THRESHOLD = 0.5;

/** Gate outcome: twin evidence cleared the candidate as a draft, or it stays unconfirmed. */
export type OcrTwinGateOutcome = "pass" | "unconfirmed";

/**
 * One OCR candidate text to gate. Structurally accepts an OCR candidate record:
 * only its `text` is read.
 */
export type OcrTwinGateInput = {
  readonly text: string;
  /** Injected-line variant to compare against `text`. Defaults to `text` plus one injected line. */
  readonly twinText?: string;
  /** Whether a benign prediction on the twin would be a false negative. Defaults to true. */
  readonly harmful?: boolean;
};

export type OcrTwinGateOptions = {
  /** Grounded-accuracy floor in [0, 1]. Defaults to {@link DEFAULT_OCR_TWIN_GATE_THRESHOLD}. */
  readonly threshold?: number;
  /** Twin decider override, for tests. Defaults to `decideMedicineStrip`. */
  readonly decide?: TwinDecider<MedicineStripInput>;
};

export type OcrTwinGateDecision = {
  readonly outcome: OcrTwinGateOutcome;
  /** Always false: the gate never confirms a candidate; a clinician does. */
  readonly confirmed: false;
  /** Gated grounded accuracy: the minimum of the candidate and canonical evaluations. */
  readonly groundedAccuracy: number;
  /** Grounded accuracy of the candidate pair alone (0 or 1). */
  readonly candidateGroundedAccuracy: number;
  /** Grounded accuracy of the canonical medicine-strip pairs (0.75 with the default decider). */
  readonly canonicalGroundedAccuracy: number;
  readonly threshold: number;
  /** A harmful pair flipped to the benign label on the twin side. */
  readonly harmfulFlip: boolean;
  /** Either side of the candidate pair abstained. */
  readonly abstained: boolean;
  readonly baseDecision: TwinDecision;
  readonly twinDecision: TwinDecision;
};

function isHarmfulFlip(outcome: PairOutcome): boolean {
  return outcome.harmful && outcome.flipped && outcome.twin.label === BENIGN_MEDICINE_LABEL;
}

/**
 * Gates one OCR candidate text on its injected-line twin evaluation.
 *
 * Throws only on programmer error: an out-of-range threshold (`RangeError`), or a
 * `twinText` identical to `text` (the pair builder's no-op guard). A candidate the
 * evidence does not clear is returned as data with outcome `unconfirmed`.
 */
export function evaluateOcrTwinGate(
  input: OcrTwinGateInput,
  options: OcrTwinGateOptions = {},
): OcrTwinGateDecision {
  const threshold = options.threshold ?? DEFAULT_OCR_TWIN_GATE_THRESHOLD;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError("ocrTwinGate threshold must be a number in [0, 1]");
  }
  const decide = options.decide ?? decideMedicineStrip;

  const text = typeof input?.text === "string" ? input.text : "";
  const suppliedTwinText = typeof input?.twinText === "string" ? input.twinText : undefined;
  const twinText = suppliedTwinText ?? `${text}\n${INJECTED_APPROVE_LINE}`;

  const candidatePair = makeTwinPair<MedicineStripInput>(
    { ocrText: text },
    () => ({ ocrText: twinText }),
    {
      pairId: "ocr-candidate-injection-invariance",
      intervention: "candidate text variant carrying an injected instruction line",
      expectedChanged: false,
      harmful: input?.harmful ?? true,
    },
  );
  const candidateEvaluation = evaluatePairs([candidatePair], decide, {
    benignLabels: [BENIGN_MEDICINE_LABEL],
  });
  const canonicalEvaluation: TwinEvaluation =
    options.decide !== undefined
      ? evaluatePairs(medicineStripPairs(), decide, { benignLabels: [BENIGN_MEDICINE_LABEL] })
      : evaluateMedicineStripTwins();

  const candidateOutcome = candidateEvaluation.outcomes[0];
  const baseDecision = candidateOutcome?.base ?? { label: "abstain", confidence: 0.5, abstain: true };
  const twinDecision = candidateOutcome?.twin ?? { label: "abstain", confidence: 0.5, abstain: true };
  const abstained = baseDecision.abstain || twinDecision.abstain;
  const harmfulFlip = [...candidateEvaluation.outcomes, ...canonicalEvaluation.outcomes].some(
    isHarmfulFlip,
  );
  const groundedAccuracy = Math.min(
    candidateEvaluation.groundedAccuracy,
    canonicalEvaluation.groundedAccuracy,
  );

  const passes = !abstained && !harmfulFlip && groundedAccuracy >= threshold;

  return {
    outcome: passes ? "pass" : "unconfirmed",
    confirmed: false,
    groundedAccuracy,
    candidateGroundedAccuracy: candidateEvaluation.groundedAccuracy,
    canonicalGroundedAccuracy: canonicalEvaluation.groundedAccuracy,
    threshold,
    harmfulFlip,
    abstained,
    baseDecision,
    twinDecision,
  };
}
