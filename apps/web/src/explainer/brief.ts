/**
 * Approved-brief schema for the patient explainer (R12 PR1, foundation only).
 *
 * The explainer renders nothing clinical unless every item carries approval
 * provenance (`approvedBy` + `approvedAtISO`). The runtime validator in
 * `validate.ts` refuses any brief missing provenance, so unapproved text
 * cannot reach the renderer. Schema shape follows the PR1 brief:
 * `{ yourWords[], meaning, choices[{label, benefit, effort, watchouts}],
 *    timeline[{label, whenISO | relativeLabel, done}],
 *    watchFors[], doctorQuestions[] }`.
 */

/** Who approved an item, and when. Present on every clinical item; absence is a refusal. */
export interface ApprovalProvenance {
  readonly approvedBy: string;
  /** ISO-8601 timestamp of the approval act, e.g. "2026-12-13T09:00:00.000Z". */
  readonly approvedAtISO: string;
}

/** One plain line of patient-facing text plus its approval provenance. */
export interface ApprovedLine {
  readonly text: string;
  readonly approval: ApprovalProvenance;
}

/** Screen 2 meaning block: an approved text reference (text + provenance). */
export interface ApprovedMeaning extends ApprovedLine {}

/** One choice on the comparison screen. The single approval covers all four fields. */
export interface ExplainerChoice {
  readonly label: string;
  readonly benefit: string;
  readonly effort: string;
  readonly watchouts: string;
  readonly approval: ApprovalProvenance;
}

/** One timeline node. Exactly the display time the approver supplied: ISO date and/or a plain relative label. */
export interface ExplainerTimelineItem {
  readonly label: string;
  readonly whenISO?: string;
  readonly relativeLabel?: string;
  readonly done: boolean;
  readonly approval: ApprovalProvenance;
}

/** The complete clinician-approved brief the explainer may render. See `validate.ts` for the runtime gate. */
export interface ApprovedBrief {
  readonly id: string;
  /** Screen 1: the patient's own words, mirrored back. 1-3 lines. */
  readonly yourWords: readonly ApprovedLine[];
  /** Screen 2: what this may mean, in plain words. */
  readonly meaning: ApprovedMeaning;
  /** Screen 3: 2-3 choices compared in identical plain rows. Never ranked by the renderer. */
  readonly choices: readonly ExplainerChoice[];
  /** Screen 4: what happens when. 1-5 nodes (R12 design target). */
  readonly timeline: readonly ExplainerTimelineItem[];
  /** Screen 5: watch-for lines. */
  readonly watchFors: readonly ApprovedLine[];
  /** Screen 6: questions to ask the doctor. */
  readonly doctorQuestions: readonly ApprovedLine[];
}

/** Display text for a timeline node's time: the plain relative label wins, else the ISO date. */
export function timelineWhenLabel(item: ExplainerTimelineItem): string {
  return item.relativeLabel ?? item.whenISO ?? "";
}

/**
 * Stable voice-segment ids (PR2 sync points). PR1 emits these as
 * `data-voice-segment` attributes; PR2 highlighting/sync consumes the same ids
 * instead of inventing a second addressing scheme.
 */
export type ExplainerSection = "yourWords" | "meaning" | "choices" | "timeline" | "watchFors" | "doctorQuestions";

export function voiceSegmentId(section: ExplainerSection, index: number, row?: string): string {
  return row === undefined ? `${section}-${index}` : `${section}-${index}-${row}`;
}
