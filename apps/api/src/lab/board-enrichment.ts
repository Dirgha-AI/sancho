/**
 * Board enrichment projector (E3-T3 follow-up, 2026-12-13).
 *
 * The digests-only board projection (board.ts `publicBoardProjection`)
 * remains the back-compat path. This module adds the optional additive
 * enrichment the evidence-board UI consumes: per-claim verbatim spans,
 * stance rows, grade reasons, and the deterministic gaps + clinician
 * questions panel. Everything here is derived **only** from fields the
 * producers already emit — corpus entries, resolved citations, pack
 * sources, and retrieval status. Nothing is fabricated:
 *
 * - A span exists only where a corpus entry resolved. Its text is the
 *   entry's exact `claimText`, offsets are `0..claimText.length` (the same
 *   capture the signed pack already stores as `quote_span` in
 *   evidence-pack.ts), and `textDigest` is the SHA-256 of that text.
 *   `model_synthesis` claims never carry a span.
 * - Stance rows are the claim's resolved citations (by construction the
 *   included set supports the claim text in this engine); contradicts and
 *   mentions stay empty until a real stance producer exists, and
 *   counterexamples are never stance rows. Population/sample size/year are
 *   `null` ("not reported") because the corpus carries none — never
 *   invented numbers. Design is the entry's real `kind`.
 * - Grade reasons are templates over real signals only (strongest cited
 *   grade/kind, the model_synthesis floor). Certainty and relevance state
 *   their absence honestly instead of inventing sample sizes or appraisal.
 * - Gaps are derived by the deterministic rules in `deriveLabBoardGaps`;
 *   `population_absent` and `unstable_claims` are **not** derived because
 *   no population or ensemble-stability field exists in this tree.
 *
 * Two entry points share the helpers: the service captures enrichment at
 * the claim-evaluation write path (brief claims), and
 * {@link enrichStoredBoard} projects a stored board+pack for the board
 * read route, re-verifying every span digest before emitting it (a
 * mismatch drops the span and is counted, per board spec §2.2).
 */
import { createHash } from "node:crypto";
import { scanForPhi, type SanchoEvidencePackV1 as SanchoEvidencePackV1Document } from "@sancho/core";
import { z } from "zod";
import type { LabCorpusEntry, LabCorpusGrade } from "./corpus.js";
import type { StoredEvidenceBoard } from "./board.js";

/** One verbatim source passage. Text is the corpus entry's exact claim text. */
export interface LabBoardSpan {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly textDigest: string;
  readonly level: "synthetic";
  readonly sourceId: string;
}

/** One included source row in a claim's stance column. Nulls render as "not reported". */
export interface LabBoardStanceRow {
  readonly sourceId: string;
  readonly citationShort: string;
  readonly design: string | null;
  readonly population: string | null;
  readonly sampleSize: number | null;
  readonly year: number | null;
  readonly whyMayDiffer: string | null;
  readonly span: LabBoardSpan | null;
}

export interface LabClaimStance {
  readonly supports: readonly LabBoardStanceRow[];
  readonly contradicts: readonly LabBoardStanceRow[];
  readonly mentions: readonly LabBoardStanceRow[];
  /** Included citable sources for this claim: the denominator counts are shown against. */
  readonly includedTotal: number;
}

export interface LabGradeReasons {
  readonly quality: string;
  readonly certainty: string;
  readonly relevance: string;
  readonly adjustments: readonly string[];
}

export type LabBoardGapKind = "only_ungradable" | "single_design" | "unexplained_split" | "thin_retrieval";

export interface LabBoardGap {
  readonly id: string;
  readonly kind: LabBoardGapKind;
  readonly title: string;
  readonly detail?: string;
  readonly whatWouldChangeGrade?: string;
  readonly clinicianQuestions: readonly string[];
}

/** SHA-256 hex of a string. Local to avoid a service↔evidence-pack import cycle. */
export function labTextDigest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Captures the verbatim span for one resolved corpus entry (the pack's `quote_span` capture, plus its text). */
export function spanForEntry(entry: LabCorpusEntry): LabBoardSpan {
  return {
    text: entry.claimText,
    start: 0,
    end: entry.claimText.length,
    textDigest: labTextDigest(entry.claimText),
    level: "synthetic",
    sourceId: entry.id,
  };
}

function stanceRowForEntry(entry: LabCorpusEntry): LabBoardStanceRow {
  return {
    sourceId: entry.id,
    citationShort: entry.citation,
    design: entry.kind,
    population: null,
    sampleSize: null,
    year: null,
    whyMayDiffer: null,
    span: spanForEntry(entry),
  };
}

/**
 * Stance for one claim from its resolved entries. Resolved citations are
 * the supports column by construction in this engine; contradicts and
 * mentions remain empty until a stance producer exists (never guessed).
 */
export function stanceForEntries(entries: readonly LabCorpusEntry[]): LabClaimStance {
  return {
    supports: entries.map(stanceRowForEntry),
    contradicts: [],
    mentions: [],
    includedTotal: entries.length,
  };
}

const GRADE_RANK: Readonly<Record<LabCorpusGrade, number>> = { A: 0, B: 1, C: 2 };

function strongestEntry(entries: readonly LabCorpusEntry[]): LabCorpusEntry {
  let best = entries[0] as LabCorpusEntry;
  for (const entry of entries) {
    if (GRADE_RANK[entry.grade] < GRADE_RANK[best.grade]) best = entry;
  }
  return best;
}

/**
 * Per-axis grade reasons from real signals only. Certainty states the
 * retrieved record carries no sample size/interval; relevance states it
 * was not critically appraised. Adjustments list only triggers that fired:
 * the model_synthesis floor. No live-record ceilings exist in this tree.
 */
export function gradeReasonsFor(input: {
  readonly grade: LabCorpusGrade | "model_synthesis";
  readonly entries: readonly LabCorpusEntry[];
}): LabGradeReasons {
  if (input.grade === "model_synthesis" || input.entries.length === 0) {
    return {
      quality: "No citable source resolves this claim; the text is model synthesis.",
      certainty: "Sample size / interval not reported in the retrieved record.",
      relevance: "No retrieved record to appraise for relevance.",
      adjustments: ["model_synthesis floor: graded U (Unable to grade)."],
    };
  }
  const strongest = strongestEntry(input.entries);
  return {
    quality: `Strongest cited synthetic entry is a ${strongest.kind} (grade ${strongest.grade}).`,
    certainty: "Sample size / interval not reported in the retrieved record.",
    relevance: "Synthetic corpus entry; population match not critically appraised.",
    adjustments: [],
  };
}

/** Claim shape the gap derivation reads. Satisfied by both brief claims and pack-projected claims. */
export interface LabGapClaimInput {
  readonly grade: string;
  readonly stance?: LabClaimStance;
}

/**
 * Deterministic gaps + clinician questions (board spec §1.6 subset that is
 * derivable from fields this tree actually carries):
 *
 * - `only_ungradable`: claims exist and every claim is model_synthesis/U.
 * - `single_design`: at least two distinct citable rows, all one design class.
 * - `unexplained_split`: a claim has supports and contradicts rows and no
 *   row carries a why-they-may-differ note.
 * - `thin_retrieval`: retrieval ran and recorded status `empty`.
 *
 * `population_absent` (no population fields) and `unstable_claims` (no
 * ensemble stability field) are deliberately not derived.
 */
export function deriveLabBoardGaps(
  claims: readonly LabGapClaimInput[],
  retrievalStatus?: string,
): { readonly gaps: readonly LabBoardGap[]; readonly clinicianQuestions: readonly string[] } {
  const gaps: LabBoardGap[] = [];
  if (
    claims.length > 0 &&
    claims.every((claim) => claim.grade === "model_synthesis" || claim.grade === "U")
  ) {
    gaps.push({
      id: "gap-only-ungradable",
      kind: "only_ungradable",
      title: "Only model-synthesis claims are available for this question.",
      detail: "No citable source resolved for these claims, so each is graded U (Unable to grade).",
      whatWouldChangeGrade: "A citable source for the claim would allow a letter grade.",
      clinicianQuestions: [
        "Is there local guideline or formulary context for this question that the retrieved set does not cover?",
        "Should this claim stay flagged needs_clinician, or is there a citable source to add?",
      ],
    });
  }
  const designBySource = new Map<string, string>();
  for (const claim of claims) {
    for (const row of [...(claim.stance?.supports ?? []), ...(claim.stance?.contradicts ?? [])]) {
      if (row.design !== null) designBySource.set(row.sourceId, row.design);
    }
  }
  const designs = [...new Set(designBySource.values())];
  if (designBySource.size >= 2 && designs.length === 1) {
    const design = designs[0] as string;
    gaps.push({
      id: "gap-single-design",
      kind: "single_design",
      title: "Citable rows share one design class.",
      detail: `All ${designBySource.size} included citable rows are of design class ${design}.`,
      whatWouldChangeGrade: "A row of a different design class would broaden the base.",
      clinicianQuestions: [
        "Is there included evidence of a different design class for this question, or is the single class expected here?",
      ],
    });
  }
  const hasUnexplainedSplit = claims.some((claim) => {
    const stance = claim.stance;
    if (stance === undefined) return false;
    const rows = [...stance.supports, ...stance.contradicts];
    return (
      stance.supports.length > 0 &&
      stance.contradicts.length > 0 &&
      rows.every((row) => row.whyMayDiffer === null || row.whyMayDiffer === "")
    );
  });
  if (hasUnexplainedSplit) {
    gaps.push({
      id: "gap-unexplained-split",
      kind: "unexplained_split",
      title: "Supporting and contradicting rows are present with no recorded explanation.",
      whatWouldChangeGrade: "A recorded population, measure, or follow-up difference would explain the split.",
      clinicianQuestions: [
        "Do the supporting and contradicting papers differ in population, measure, or follow-up in a way the board has not recorded?",
      ],
    });
  }
  if (retrievalStatus === "empty") {
    gaps.push({
      id: "gap-thin-retrieval",
      kind: "thin_retrieval",
      title: "Retrieval returned no hits for this question.",
      detail: "The included set is empty, so counts have a zero denominator.",
      whatWouldChangeGrade: "A retrieved record for this question would give the counts a denominator.",
      clinicianQuestions: [
        "Was the search scope for this question too narrow, or is there no retrievable source?",
      ],
    });
  }
  const clinicianQuestions = [...new Set(gaps.flatMap((gap) => [...gap.clinicianQuestions]))];
  return { gaps, clinicianQuestions };
}

/** One enriched claim on the board read response (camelCase, mirrors the brief claim enrichment). */
export interface LabBoardClaimView {
  readonly id: string;
  readonly text: string;
  readonly grade: "A" | "B" | "C" | "D" | "U";
  readonly status: string;
  readonly modelSynthesis: boolean;
  readonly citations: readonly string[];
  readonly counterexamples: readonly string[];
  readonly spans: readonly LabBoardSpan[];
  readonly stance: LabClaimStance;
  readonly gradeReasons: LabGradeReasons;
}

export interface LabBoardEnrichment {
  readonly claims: readonly LabBoardClaimView[];
  readonly gaps: readonly LabBoardGap[];
  readonly clinicianQuestions: readonly string[];
  /** Spans dropped because the stored span digest did not match the corpus text. */
  readonly spanIntegrityFailures: number;
}

const HEX_64 = /^[0-9a-f]{64}$/;

function assertEnrichmentClean(claims: readonly LabBoardClaimView[]): void {
  const strings: string[] = [];
  // Machine-minted identifiers (claim ids, citation source ids) can carry
  // random hex digit runs that trip the phone detector — same rationale as
  // the board-record scan in board.ts. Human text fields stay scanned.
  const MACHINE_ID_KEYS: ReadonlySet<string> = new Set(["id", "sourceId"]);
  const walk = (value: unknown, key?: string): void => {
    if (key !== undefined && MACHINE_ID_KEYS.has(key)) return;
    if (typeof value === "string") strings.push(value);
    else if (Array.isArray(value)) value.forEach((item) => walk(item));
    else if (value !== null && typeof value === "object") {
      for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) walk(child, childKey);
    }
  };
  walk(claims);
  for (const text of strings) {
    if (HEX_64.test(text)) continue;
    if (!scanForPhi(text).clean) throw new Error("phi_detected");
  }
}

/**
 * Projects a stored board+pack onto the enriched board payload. Span
 * digests from the pack's `quote_span` are re-verified against the corpus
 * text before a span is emitted; a mismatch drops that span (counted in
 * `spanIntegrityFailures`) rather than rendering against a bad digest.
 * A board with no pack yields empty claims — claims are never invented.
 */
/** Projects one signed pack's claims onto enriched claim views (shared by the board read and the PR5 receipt projector). */
export function enrichPackClaims(
  pack: SanchoEvidencePackV1Document,
  corpus: readonly LabCorpusEntry[],
): { readonly claims: readonly LabBoardClaimView[]; readonly spanIntegrityFailures: number } {
  const corpusById = new Map(corpus.map((entry) => [entry.id, entry] as const));
  let spanIntegrityFailures = 0;
  const claims: LabBoardClaimView[] = pack.claims.map((claim) => {
    const modelSynthesis = claim.sources.every((source) => source.kind === "model_synthesis");
    const entries: LabCorpusEntry[] = [];
    const spans: LabBoardSpan[] = [];
    for (const source of claim.sources) {
      if (source.kind === "model_synthesis") continue;
      const entry = corpusById.get(source.source_id);
      if (entry === undefined) continue;
      entries.push(entry);
      const quoteSpan = source.quote_span;
      if (quoteSpan !== undefined) {
        const verified =
          quoteSpan.start === 0 &&
          quoteSpan.end === entry.claimText.length &&
          quoteSpan.text_digest === labTextDigest(entry.claimText);
        if (verified) spans.push(spanForEntry(entry));
        else spanIntegrityFailures += 1;
      }
    }
    const stanceEntries = entries;
    const supports = stanceEntries.map((entry) => {
      const span = spans.find((candidate) => candidate.sourceId === entry.id) ?? null;
      return {
        sourceId: entry.id,
        citationShort: entry.citation,
        design: entry.kind,
        population: null,
        sampleSize: null,
        year: null,
        whyMayDiffer: null,
        span,
      };
    });
    return {
      id: claim.claim_id,
      text: claim.text,
      grade: claim.grade,
      status: claim.status,
      modelSynthesis,
      citations: entries.map((entry) => entry.id),
      counterexamples: [...claim.counterexamples],
      spans,
      stance: { supports, contradicts: [], mentions: [], includedTotal: supports.length },
      gradeReasons: gradeReasonsFor({
        grade: modelSynthesis ? "model_synthesis" : (claim.grade as LabCorpusGrade),
        entries,
      }),
    };
  });
  assertEnrichmentClean(claims);
  return { claims, spanIntegrityFailures };
}

export function enrichStoredBoard(
  stored: StoredEvidenceBoard,
  corpus: readonly LabCorpusEntry[],
): LabBoardEnrichment {
  const pack: SanchoEvidencePackV1Document | undefined = stored.pack;
  if (pack === undefined) {
    return { claims: [], gaps: [], clinicianQuestions: [], spanIntegrityFailures: 0 };
  }
  const { claims, spanIntegrityFailures } = enrichPackClaims(pack, corpus);
  const { gaps, clinicianQuestions } = deriveLabBoardGaps(claims);
  return { claims, gaps, clinicianQuestions, spanIntegrityFailures };
}

/** Wire schemas for the additive enrichment fields (brief claims + board read). */
export const LabBoardSpanSchema = z.strictObject({
  text: z.string().min(1),
  start: z.int().min(0),
  end: z.int().min(0),
  textDigest: z.string().regex(HEX_64),
  level: z.literal("synthetic"),
  sourceId: z.string().min(1),
});
export type LabBoardSpanWire = z.infer<typeof LabBoardSpanSchema>;

export const LabBoardStanceRowSchema = z.strictObject({
  sourceId: z.string().min(1),
  citationShort: z.string().min(1),
  design: z.string().nullable(),
  population: z.string().nullable(),
  sampleSize: z.number().nullable(),
  year: z.number().nullable(),
  whyMayDiffer: z.string().nullable(),
  span: LabBoardSpanSchema.nullable(),
});

export const LabClaimStanceSchema = z.strictObject({
  supports: z.array(LabBoardStanceRowSchema),
  contradicts: z.array(LabBoardStanceRowSchema),
  mentions: z.array(LabBoardStanceRowSchema),
  includedTotal: z.int().min(0),
});

export const LabGradeReasonsSchema = z.strictObject({
  quality: z.string().min(1),
  certainty: z.string().min(1),
  relevance: z.string().min(1),
  adjustments: z.array(z.string()),
});

export const LabBoardGapSchema = z.strictObject({
  id: z.string().min(1),
  kind: z.enum(["only_ungradable", "single_design", "unexplained_split", "thin_retrieval"]),
  title: z.string().min(1),
  detail: z.string().min(1).optional(),
  whatWouldChangeGrade: z.string().min(1).optional(),
  clinicianQuestions: z.array(z.string().min(1)),
});

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const Iso = z.string().min(1);

/**
 * PR5 signed board receipt payload: the canonical content the receipt
 * signature commits to. Claims/spans/counterexamples enter as SHA-256
 * digests (never raw text beyond what the enriched board already shows);
 * the tenant organisation enters only as `organizationDigest` so the raw
 * organisation id never crosses to a client. Issued server-side by
 * board-receipt.ts; legacy boards created before PR5 have no receipt.
 */
export const EvidenceBoardReceiptSpan = z.strictObject({
  sourceId: z.string().min(1),
  textDigest: Sha256,
  start: z.int().min(0),
  end: z.int().min(0),
});

export const EvidenceBoardReceiptStanceRow = z.strictObject({
  sourceId: z.string().min(1),
  citationShort: z.string().min(1),
  design: z.string().nullable(),
  population: z.string().nullable(),
  sampleSize: z.number().nullable(),
  year: z.number().nullable(),
  whyMayDiffer: z.string().nullable(),
  span: EvidenceBoardReceiptSpan.nullable(),
});

export const EvidenceBoardReceiptPayload = z.strictObject({
  version: z.literal(1),
  boardId: z.string().min(1),
  briefId: z.string().min(1),
  briefDigest: Sha256,
  packDigest: Sha256,
  organizationDigest: Sha256,
  releasedAt: Iso,
  requesterRole: z.string().min(1),
  clinicalAuthority: z.literal(false),
  claims: z.array(
    z.strictObject({
      id: z.string().min(1),
      textDigest: Sha256,
      grade: z.enum(["A", "B", "C", "D", "U"]),
      status: z.string().min(1),
      modelSynthesis: z.boolean(),
      spans: z.array(EvidenceBoardReceiptSpan),
      stance: z.strictObject({
        supports: z.array(EvidenceBoardReceiptStanceRow),
        contradicts: z.array(EvidenceBoardReceiptStanceRow),
        mentions: z.array(EvidenceBoardReceiptStanceRow),
        includedTotal: z.int().min(0),
      }),
      counterexamples: z.array(Sha256),
    }),
  ),
  gaps: z.array(LabBoardGapSchema),
  clinicianQuestions: z.array(z.string()),
});
export type EvidenceBoardReceiptPayload = z.infer<typeof EvidenceBoardReceiptPayload>;

/**
 * Stored receipt reference on the board record (PR5, additive). `signature`
 * is base64url Ed25519 over the domain-separated payload digest;
 * `publicKeyPem` is embedded so the receipt is self-verifying offline
 * (governance receipt pattern); `keyLabel` is the human label, e.g.
 * `pinned:<short id>` / `ephemeral:<short id>` — never a fabricated pass.
 */
export const EvidenceBoardReceiptRef = z.strictObject({
  payload: EvidenceBoardReceiptPayload,
  payloadDigest: Sha256,
  signature: z.string().min(1),
  keyId: z.string().min(1),
  keyLabel: z.string().min(1),
  publicKeyPem: z.string().min(1),
  issuedAt: Iso,
});
export type EvidenceBoardReceiptRef = z.infer<typeof EvidenceBoardReceiptRef>;

/**
 * Stored follow-up question on the board record (PR6, additive). Only
 * clinician-confirmed questions are ever persisted; drafts are derived on
 * demand by board-followups.ts and never stored. `confirmedBy` clinician
 * identity is deliberately NOT stored (board records carry pseudonyms
 * only, PR3 invariant) — the confirming role gates the write, the instant
 * is the audit trail. Text is the stored clinician-question template
 * verbatim, never paraphrased.
 */
export const LabFollowUpStoredSchema = z.strictObject({
  id: z.string().min(1),
  text: z.string().min(1),
  sourceClaimIds: z.array(z.string().min(1)),
  sourceSpanDigests: z.array(Sha256),
  status: z.enum(["draft", "confirmed"]),
  confirmedAt: Iso.optional(),
});
export type LabFollowUpStored = z.infer<typeof LabFollowUpStoredSchema>;
