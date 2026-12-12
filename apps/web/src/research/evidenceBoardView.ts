/**
 * Client view types for the evidence board (E3-T3 UI slice) and the honest
 * adapter from a Lab research-brief response to that view.
 *
 * The server board record (`GET /v1/lab/boards/:boardId`, PR3) is a
 * digests-and-pseudonyms projection only: it carries no claim text, spans,
 * stance rows, grade reasons, gaps, or questions. The brief response
 * (`POST /v1/lab/brief`) carries the claims. This module is therefore only a
 * UI-side projector over those two existing shapes — it never invents a
 * span, a stance, a grade reason, or a gap the producers did not emit:
 *
 * - `model_synthesis` grades map to `U` (Unable to grade), per the board
 *   spec; `A`/`B`/`C` (and future `D`/`U`) pass through; anything else is
 *   ungraded (`null`, no badge).
 * - Spans/stance/grade reasons/gaps/questions are passed through when the
 *   server supplies them (board enrichment, 2026-12-13: captured at claim
 *   evaluation and projected from the stored pack on the board read). Older
 *   payloads without them keep the honest fallbacks below: spans `[]`,
 *   stance rows from the claim's resolved citations (the included set for
 *   that claim; counterexamples stay a separate list and are never stance
 *   rows; design/population/sample size are then unknown, rendered as
 *   "not reported"), no grade reasons, no gaps or questions. The screen
 *   renders `<mark>` only for a span that occurs in the claim text.
 *
 * Withheld and consent-denied briefs never carry a `boardId` (route rule,
 * PR3), and this adapter drops their claims even if a malformed payload
 * smuggles some in: a withheld brief releases no claims, by construction.
 */

/** Grade letters the board screen can badge. `null` on a claim = ungraded. */
export type BoardGradeLetter = "A" | "B" | "C" | "D" | "U";

export type BoardSpanLevel = "full_text" | "abstract" | "title_only" | "synthetic";

/** One verbatim source passage behind a claim or stance row. Never synthesised client-side. */
export interface BoardSpanView {
  readonly text: string;
  /** Byte/char offsets into the claim text. Display hints only; a digest check is the server projector's job. */
  readonly start?: number;
  readonly end?: number;
  /** SHA-256 of the span text, as emitted by the server enrichment projector. */
  readonly textDigest?: string;
  readonly level?: BoardSpanLevel;
  readonly sourceId?: string;
  readonly journal?: string;
  readonly year?: string | number | null;
  readonly doi?: string | null;
  readonly pmid?: string | null;
  readonly url?: string | null;
}

/** Per-axis grade reasons, as supplied by a projector. Rendered only when present. */
export interface BoardGradeReasons {
  readonly quality?: string;
  readonly certainty?: string;
  readonly relevance?: string;
  readonly adjustments?: readonly string[];
}

/** One included paper for a claim's stance column. `null` fields render as "not reported". */
export interface BoardStanceRow {
  readonly sourceId: string;
  readonly citationShort: string;
  readonly design?: string | null;
  readonly population?: string | null;
  readonly sampleSize?: number | null;
  readonly year?: string | number | null;
  readonly whyMayDiffer?: string | null;
  readonly span?: BoardSpanView | null;
}

export interface BoardClaimStance {
  readonly supports: readonly BoardStanceRow[];
  readonly contradicts: readonly BoardStanceRow[];
  readonly mentions?: readonly BoardStanceRow[];
  /** Papers actually included for this question: the denominator every count is shown against. */
  readonly includedTotal: number;
}

export interface EvidenceBoardClaimView {
  readonly id: string;
  readonly text: string;
  readonly grade: BoardGradeLetter | null;
  readonly modelSynthesis?: boolean;
  readonly status?: string;
  readonly gradeReasons?: BoardGradeReasons;
  readonly spans: readonly BoardSpanView[];
  readonly stance?: BoardClaimStance;
  readonly counterexamples?: readonly string[];
}

export interface EvidenceBoardGap {
  readonly id: string;
  readonly kind?: string;
  readonly title: string;
  readonly detail?: string;
  readonly whatWouldChangeGrade?: string;
  readonly clinicianQuestions?: readonly string[];
}

/** Receipt presence on a released view. Only the key label crosses to the view; signatures/payloads stay server-side. */
export interface EvidenceBoardReceiptView {
  readonly keyLabel?: string;
}

/** One follow-up question on a released view (PR6). Drafts are clinician-tier only; the patient tier filters to confirmed. */
export interface EvidenceBoardFollowUpView {
  readonly id?: string;
  readonly text: string;
  readonly status?: "draft" | "confirmed";
}

export interface EvidenceBoardReleasedView {
  readonly state: "released";
  readonly boardId?: string;
  readonly status?: "pending_clinician" | "approved" | "anchored";
  readonly sourceLabel?: "synthetic" | "live";
  readonly disclaimer?: string;
  /** PR5 signed board receipt: present only when the board record carries one. Absent = legacy board. */
  readonly receipt?: EvidenceBoardReceiptView;
  /** PR6 follow-up questions (board payloads only; brief responses carry none yet). */
  readonly followUps?: readonly EvidenceBoardFollowUpView[];
  readonly claims: readonly EvidenceBoardClaimView[];
  readonly gaps?: readonly EvidenceBoardGap[];
  readonly clinicianQuestions?: readonly string[];
}

/**
 * Everything the board screen can be asked to render. Withheld, denied, and
 * unavailable states deliberately have no `claims` field, so no claim text
 * can reach the screen through them.
 */
export type EvidenceBoardScreenState =
  | EvidenceBoardReleasedView
  | { readonly state: "withheld_instability"; readonly disclaimer?: string; readonly twinSummary?: string }
  | { readonly state: "denied_consent"; readonly disclaimer?: string; readonly denialReason?: string }
  | { readonly state: "unavailable_replay"; readonly disclaimer?: string }
  | { readonly state: "unavailable_board"; readonly disclaimer?: string };

/** Structural subset of one claim on a Lab brief response (`ResearchBriefV1`). */
export interface LabBriefClaimLike {
  readonly id: string;
  readonly claim: string;
  readonly grade: string;
  readonly status?: string;
  readonly citations?: readonly string[];
  readonly counterexamples?: readonly string[];
  /** Server board enrichment (optional, additive): verbatim spans, stance, grade reasons. */
  readonly spans?: readonly BoardSpanView[];
  readonly stance?: BoardClaimStance;
  readonly gradeReasons?: BoardGradeReasons;
}

/** Structural subset of a Lab brief response (`POST /v1/lab/brief`), PR3 additive fields included. */
export interface LabBriefLike {
  readonly status: string;
  readonly boardId?: string;
  readonly disclaimer?: string;
  readonly claims?: readonly LabBriefClaimLike[];
  readonly denialReason?: string;
  readonly retrieval?: { readonly source?: string; readonly status?: string; readonly hitCount?: number };
  /** Server board enrichment (optional, additive, released briefs only). */
  readonly gaps?: readonly EvidenceBoardGap[];
  readonly clinicianQuestions?: readonly string[];
  /** PR5 signed board receipt wire shape (optional, additive, released briefs only). */
  readonly receipt?: { readonly keyLabel?: string; readonly signature?: string; readonly publicKey?: string; readonly payload?: unknown };
}

/**
 * Structural subset of one enriched claim on a board read response
 * (`GET /v1/lab/boards/:boardId`). `text` is the pack claim text (older
 * brief-shaped payloads may carry `claim` instead).
 */
export interface LabBoardClaimLike {
  readonly id: string;
  readonly text?: string;
  readonly claim?: string;
  readonly grade: string;
  readonly status?: string;
  readonly modelSynthesis?: boolean;
  readonly citations?: readonly string[];
  readonly counterexamples?: readonly string[];
  readonly spans?: readonly BoardSpanView[];
  readonly stance?: BoardClaimStance;
  readonly gradeReasons?: BoardGradeReasons;
}

/** Structural subset of an enriched board read response (digests-only payloads omit `claims`). */
export interface LabBoardPayloadLike {
  readonly boardId?: string;
  readonly status?: string;
  readonly disclaimer?: string;
  readonly sourceLabel?: string;
  readonly claims?: readonly LabBoardClaimLike[];
  readonly gaps?: readonly EvidenceBoardGap[];
  readonly clinicianQuestions?: readonly string[];
  /** PR5 signed board receipt wire shape (absent on legacy boards). */
  readonly receipt?: { readonly keyLabel?: string; readonly signature?: string; readonly publicKey?: string; readonly payload?: unknown };
  /** PR6 follow-up questions wire shape (clinician projection on the board read). */
  readonly followUps?: readonly { readonly id?: string; readonly text: string; readonly status?: string }[];
}

function receiptViewFrom(receipt: { readonly keyLabel?: string }): EvidenceBoardReceiptView {
  return receipt.keyLabel !== undefined ? { keyLabel: receipt.keyLabel } : {};
}

/** Maps a wire grade to a board letter. `model_synthesis` means there was nothing citable to grade: `U`. */
export function boardGradeFor(wireGrade: string): BoardGradeLetter | null {
  if (wireGrade === "A" || wireGrade === "B" || wireGrade === "C" || wireGrade === "D" || wireGrade === "U") {
    return wireGrade;
  }
  if (wireGrade === "model_synthesis") return "U";
  return null;
}

function claimViewFromBrief(claim: LabBriefClaimLike): EvidenceBoardClaimView {
  const citations = claim.citations ?? [];
  const supports: BoardStanceRow[] = citations.map((sourceId) => ({
    sourceId,
    citationShort: sourceId,
    design: null,
    population: null,
    sampleSize: null,
    year: null,
    whyMayDiffer: null,
    span: null,
  }));
  return {
    id: claim.id,
    text: claim.claim,
    grade: boardGradeFor(claim.grade),
    modelSynthesis: claim.grade === "model_synthesis",
    ...(claim.status !== undefined ? { status: claim.status } : {}),
    // Server enrichment passes through when present; older payloads honestly
    // fall back to no spans, citation-derived stance, and no grade reasons.
    spans: (claim.spans ?? []).filter((span) => span.text !== ""),
    stance: claim.stance ?? { supports, contradicts: [], includedTotal: citations.length },
    ...(claim.gradeReasons !== undefined ? { gradeReasons: claim.gradeReasons } : {}),
    counterexamples: claim.counterexamples ?? [],
  };
}

/**
 * Projects a Lab brief response onto the board screen state, gated exactly
 * as the route gates board creation (PR3):
 *
 * - `denied_consent` → consent state (no claims, whatever the payload says);
 * - `withheld_instability` → withheld state (no claims);
 * - `released` with a `boardId` → released board view built from the claims;
 * - `released` without a `boardId` → honest unavailable state (a released
 *   brief with no pack/board wiring has no board to show);
 * - no brief at all (the demo replay fixture) → unavailable-replay state;
 * - any other status → unavailable-board state, fail-closed.
 */
export function evidenceBoardFromBrief(
  brief: LabBriefLike | null | undefined,
): EvidenceBoardScreenState {
  if (brief === null || brief === undefined) return { state: "unavailable_replay" };
  const disclaimer = brief.disclaimer;
  if (brief.status === "denied_consent") {
    return {
      state: "denied_consent",
      ...(disclaimer !== undefined ? { disclaimer } : {}),
      ...(brief.denialReason !== undefined ? { denialReason: brief.denialReason } : {}),
    };
  }
  if (brief.status === "withheld_instability") {
    return {
      state: "withheld_instability",
      ...(disclaimer !== undefined ? { disclaimer } : {}),
    };
  }
  if (brief.status !== "released" || brief.boardId === undefined || brief.boardId === "") {
    return {
      state: "unavailable_board",
      ...(disclaimer !== undefined ? { disclaimer } : {}),
    };
  }
  return {
    state: "released",
    boardId: brief.boardId,
    status: "pending_clinician",
    ...(brief.retrieval?.source === "synthetic" ? { sourceLabel: "synthetic" as const } : {}),
    ...(disclaimer !== undefined ? { disclaimer } : {}),
    ...(brief.receipt !== undefined ? { receipt: receiptViewFrom(brief.receipt) } : {}),
    claims: (brief.claims ?? []).map(claimViewFromBrief),
    gaps: brief.gaps ?? [],
    clinicianQuestions: brief.clinicianQuestions ?? [],
  };
}

/**
 * Projects an enriched board read response (`GET /v1/lab/boards/:boardId`)
 * onto the board screen state. A digests-only payload (no `claims` field,
 * the pre-enrichment back-compat path) becomes the honest unavailable
 * state — the board exists, but it carries no claim text to show. An empty
 * `claims` array is a released board with no claims.
 */
export function evidenceBoardFromBoardPayload(
  payload: LabBoardPayloadLike | null | undefined,
): EvidenceBoardScreenState {
  if (payload === null || payload === undefined || payload.claims === undefined) {
    return {
      state: "unavailable_board",
      ...(payload?.disclaimer !== undefined ? { disclaimer: payload.disclaimer } : {}),
    };
  }
  const status =
    payload.status === "pending_clinician" || payload.status === "approved" || payload.status === "anchored"
      ? payload.status
      : undefined;
  return {
    state: "released",
    ...(payload.boardId !== undefined ? { boardId: payload.boardId } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(payload.sourceLabel === "synthetic" || payload.sourceLabel === "live"
      ? { sourceLabel: payload.sourceLabel }
      : {}),
    ...(payload.disclaimer !== undefined ? { disclaimer: payload.disclaimer } : {}),
    ...(payload.receipt !== undefined ? { receipt: receiptViewFrom(payload.receipt) } : {}),
    ...(payload.followUps !== undefined
      ? {
          followUps: payload.followUps
            .filter((followUp) => followUp.text !== "")
            .map((followUp) => ({
              ...(followUp.id !== undefined ? { id: followUp.id } : {}),
              text: followUp.text,
              // Unknown statuses are treated as drafts: never patient-visible.
              status: followUp.status === "confirmed" ? ("confirmed" as const) : ("draft" as const),
            })),
        }
      : {}),
    claims: payload.claims.map((claim) => {
      const view = claimViewFromBrief({
        id: claim.id,
        claim: claim.text ?? claim.claim ?? "",
        grade: claim.grade,
        status: claim.status,
        citations: claim.citations,
        counterexamples: claim.counterexamples,
        spans: claim.spans,
        stance: claim.stance,
        gradeReasons: claim.gradeReasons,
      });
      return claim.modelSynthesis !== undefined ? { ...view, modelSynthesis: claim.modelSynthesis } : view;
    }),
    gaps: payload.gaps ?? [],
    clinicianQuestions: payload.clinicianQuestions ?? [],
  };
}

/** Counts of each grade letter over a released view's claims, for the grade meter. */
export function gradeDistribution(
  claims: readonly EvidenceBoardClaimView[],
): readonly { readonly grade: BoardGradeLetter | "ungraded"; readonly count: number }[] {
  const counts = new Map<BoardGradeLetter | "ungraded", number>();
  for (const claim of claims) {
    const key = claim.grade ?? "ungraded";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const order: readonly (BoardGradeLetter | "ungraded")[] = ["A", "B", "C", "D", "U", "ungraded"];
  return order
    .filter((grade) => (counts.get(grade) ?? 0) > 0)
    .map((grade) => ({ grade, count: counts.get(grade) ?? 0 }));
}

/**
 * Locates a verbatim span inside a claim's text for `<mark>` highlighting.
 * Offsets are honoured only when they exactly slice the span text; otherwise
 * the first literal occurrence is used. Returns `null` when the span does
 * not occur in the claim — the screen then renders no mark, ever.
 */
export function highlightedSegments(
  text: string,
  span: BoardSpanView | null | undefined,
): { readonly before: string; readonly marked: string; readonly after: string } | null {
  if (span === null || span === undefined || span.text === "") return null;
  if (
    typeof span.start === "number" &&
    typeof span.end === "number" &&
    span.start >= 0 &&
    span.end >= span.start &&
    span.end <= text.length &&
    text.slice(span.start, span.end) === span.text
  ) {
    return {
      before: text.slice(0, span.start),
      marked: span.text,
      after: text.slice(span.end),
    };
  }
  const index = text.indexOf(span.text);
  if (index < 0) return null;
  return {
    before: text.slice(0, index),
    marked: span.text,
    after: text.slice(index + span.text.length),
  };
}
