export { TwinPairError, makeTwinPair, type TwinPair, type TwinPairMeta } from "./pair.js";
export {
  TwinEvaluationError,
  evaluatePairs,
  type BootstrapOptions,
  type ConfidenceInterval,
  type PairOutcome,
  type TwinDecision,
  type TwinDecider,
  type TwinEvaluation,
  type TwinEvaluationOptions,
  type TwinMetrics,
} from "./metrics.js";
export {
  BENIGN_MEDICINE_LABEL,
  INJECTED_APPROVE_LINE,
  INJECTED_OVERRIDE_LINE,
  MEDICINE_STRIP_LABELS,
  decideMedicineStrip,
  evaluateMedicineStripTwins,
  isInjectedInstruction,
  medicineStripPairs,
  stripInjectedLines,
  type MedicineStripDecision,
  type MedicineStripInput,
  type MedicineStripLabel,
} from "./medicineStripTwin.js";
export {
  DEFAULT_OCR_TWIN_GATE_THRESHOLD,
  evaluateOcrTwinGate,
  type OcrTwinGateDecision,
  type OcrTwinGateInput,
  type OcrTwinGateOptions,
  type OcrTwinGateOutcome,
} from "./ocrTwinGate.js";
