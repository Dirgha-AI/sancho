import { timelineWhenLabel, voiceSegmentId } from "./brief";
import { checkPlainText } from "./guard";

/**
 * Voice-segment model for the explainer player (R12 PR2, sync contract only).
 *
 * `buildExplainerSegments` turns an approved brief into the ordered segment
 * list a future TTS/recording engine will speak. It is deliberately
 * per-item, unlike the all-or-nothing `validateApprovedBrief` gate:
 * an item that lacks approval provenance, or whose text fails the
 * plain-word / number-format guards, is **omitted and reported** in
 * `warnings` — it is never spoken and never silently dropped. Segment ids
 * are the same `data-voice-segment` ids the renderers already emit
 * (`brief.ts`), so player highlighting and diagram rings share one
 * addressing scheme.
 */

export type ExplainerSegmentKind =
  | "yourWords"
  | "meaning"
  | "choice"
  | "timeline"
  | "watchFor"
  | "question"
  | "teachBack";

export interface ExplainerVoiceSegment {
  readonly segmentId: string;
  readonly kind: ExplainerSegmentKind;
  readonly text: string;
}

export type SegmentWarningCode =
  | "MISSING_FIELD"
  | "EMPTY_TEXT"
  | "MISSING_PROVENANCE"
  | "INVALID_TIMESTAMP"
  | "PLAIN_WORD"
  | "NUMBER_FORMAT";

export interface SegmentWarning {
  readonly segmentId: string;
  readonly path: string;
  readonly code: SegmentWarningCode;
  readonly message: string;
}

export interface BuildSegmentsOptions {
  /** Optional final teach-back prompt segment (kind `teachBack`), appended last when plain-clean. */
  readonly teachBackText?: string;
}

export interface BuiltSegments {
  readonly segments: readonly ExplainerVoiceSegment[];
  readonly warnings: readonly SegmentWarning[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function approvalProblem(raw: unknown): SegmentWarningCode | null {
  if (
    !isRecord(raw) ||
    typeof raw["approvedBy"] !== "string" ||
    raw["approvedBy"].trim() === "" ||
    typeof raw["approvedAtISO"] !== "string" ||
    raw["approvedAtISO"].trim() === ""
  ) {
    return "MISSING_PROVENANCE";
  }
  if (Number.isNaN(Date.parse(raw["approvedAtISO"]))) {
    return "INVALID_TIMESTAMP";
  }
  return null;
}

/** Returns warning codes for one text field, or null when plain-clean and present. */
function textProblem(raw: unknown): SegmentWarningCode | null {
  if (typeof raw !== "string") return "MISSING_FIELD";
  if (raw.trim() === "") return "EMPTY_TEXT";
  const check = checkPlainText(raw);
  if (check.plainWords.length > 0) return "PLAIN_WORD";
  if (check.numbers.length > 0) return "NUMBER_FORMAT";
  return null;
}

function warn(
  warnings: SegmentWarning[],
  segmentId: string,
  path: string,
  code: SegmentWarningCode,
): void {
  warnings.push({ segmentId, path, code, message: `${path}: ${code}` });
}

/**
 * Builds ordered voice segments from an unknown brief-shaped input.
 * Never throws. Only items with valid approval provenance and plain-clean
 * text become segments; every omission is collected as a typed warning
 * keyed by the segment id that would have been spoken.
 */
export function buildExplainerSegments(
  input: unknown,
  options: BuildSegmentsOptions = {},
): BuiltSegments {
  const segments: ExplainerVoiceSegment[] = [];
  const warnings: SegmentWarning[] = [];
  if (!isRecord(input)) {
    return {
      segments,
      warnings: [{ segmentId: "brief", path: "$", code: "MISSING_FIELD", message: "$: brief must be an object" }],
    };
  }

  const pushLine = (
    section: "yourWords" | "watchFors" | "doctorQuestions",
    kind: ExplainerSegmentKind,
    items: unknown,
    path: string,
  ): void => {
    if (!Array.isArray(items)) {
      warn(warnings, section, path, "MISSING_FIELD");
      return;
    }
    items.forEach((item, index) => {
      const segmentId = voiceSegmentId(section, index);
      const itemPath = `${path}[${index}]`;
      if (!isRecord(item)) {
        warn(warnings, segmentId, itemPath, "MISSING_FIELD");
        return;
      }
      const problem = approvalProblem(item["approval"]) ?? textProblem(item["text"]);
      if (problem !== null) {
        warn(warnings, segmentId, problem.startsWith("MISSING_PROVENANCE") || problem === "INVALID_TIMESTAMP" ? `${itemPath}.approval` : `${itemPath}.text`, problem);
        return;
      }
      segments.push({ segmentId, kind, text: item["text"] as string });
    });
  };

  pushLine("yourWords", "yourWords", input["yourWords"], "yourWords");

  const meaning = input["meaning"];
  if (!isRecord(meaning)) {
    warn(warnings, "meaning-0", "meaning", "MISSING_FIELD");
  } else {
    const problem = approvalProblem(meaning["approval"]) ?? textProblem(meaning["text"]);
    if (problem !== null) {
      warn(warnings, "meaning-0", problem === "MISSING_PROVENANCE" || problem === "INVALID_TIMESTAMP" ? "meaning.approval" : "meaning.text", problem);
    } else {
      segments.push({ segmentId: voiceSegmentId("meaning", 0), kind: "meaning", text: meaning["text"] as string });
    }
  }

  const choices = input["choices"];
  if (!Array.isArray(choices)) {
    warn(warnings, "choices", "choices", "MISSING_FIELD");
  } else {
    choices.forEach((choice, index) => {
      const choicePath = `choices[${index}]`;
      const rowSegments: { readonly row?: string; readonly field: string }[] = [
        { field: "label" },
        { row: "benefit", field: "benefit" },
        { row: "effort", field: "effort" },
        { row: "watchouts", field: "watchouts" },
      ];
      if (!isRecord(choice)) {
        for (const { row } of rowSegments) {
          warn(warnings, voiceSegmentId("choices", index, row), choicePath, "MISSING_FIELD");
        }
        return;
      }
      const approval = approvalProblem(choice["approval"]);
      for (const { row, field } of rowSegments) {
        const segmentId = voiceSegmentId("choices", index, row);
        if (approval !== null) {
          warn(warnings, segmentId, `${choicePath}.approval`, approval);
          continue;
        }
        const problem = textProblem(choice[field]);
        if (problem !== null) {
          warn(warnings, segmentId, `${choicePath}.${field}`, problem);
          continue;
        }
        segments.push({ segmentId, kind: "choice", text: choice[field] as string });
      }
    });
  }

  const timeline = input["timeline"];
  if (!Array.isArray(timeline)) {
    warn(warnings, "timeline", "timeline", "MISSING_FIELD");
  } else {
    timeline.forEach((item, index) => {
      const segmentId = voiceSegmentId("timeline", index);
      const itemPath = `timeline[${index}]`;
      if (!isRecord(item)) {
        warn(warnings, segmentId, itemPath, "MISSING_FIELD");
        return;
      }
      const approval = approvalProblem(item["approval"]);
      if (approval !== null) {
        warn(warnings, segmentId, `${itemPath}.approval`, approval);
        return;
      }
      const labelProblem = textProblem(item["label"]);
      if (labelProblem !== null) {
        warn(warnings, segmentId, `${itemPath}.label`, labelProblem);
        return;
      }
      const relative = item["relativeLabel"];
      if (typeof relative === "string" && relative.trim() !== "") {
        const relativeProblem = textProblem(relative);
        if (relativeProblem !== null) {
          warn(warnings, segmentId, `${itemPath}.relativeLabel`, relativeProblem);
          return;
        }
      }
      const when = timelineWhenLabel(item as never);
      const text = when.trim() === "" ? (item["label"] as string) : `${item["label"] as string} ${when}`;
      segments.push({ segmentId, kind: "timeline", text });
    });
  }

  pushLine("watchFors", "watchFor", input["watchFors"], "watchFors");
  pushLine("doctorQuestions", "question", input["doctorQuestions"], "doctorQuestions");

  if (options.teachBackText !== undefined) {
    const segmentId = "teachBack-0";
    const problem = textProblem(options.teachBackText);
    if (problem !== null) {
      warn(warnings, segmentId, "teachBackText", problem);
    } else {
      segments.push({ segmentId, kind: "teachBack", text: options.teachBackText });
    }
  }

  return { segments, warnings };
}
