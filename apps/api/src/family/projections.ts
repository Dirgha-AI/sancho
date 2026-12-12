/**
 * Scoped shared projections (PR-4).
 *
 * The projection source is the only place summary/evidence material enters
 * the share endpoints. PR-4 ships a fixture-shaped in-memory source seeded
 * by the host/tests — it deliberately does NOT pull lab/board internals:
 * producers supply plain patient-words summaries and claim/span digests.
 *
 * Shape discipline (asserted in tests):
 * - summary projection (caregiver/friend): patient-words summary, timeline
 *   labels, plain watch-fors, doctor questions. No evidence spans, no fact
 *   internals, no grades.
 * - evidence projection (consultant): claims with span digests + grades.
 *   No summary/medical fields, and no export/download fields of any kind.
 */

export interface PatientSummarySource {
  readonly patientWordsSummary: string;
  readonly timelineLabels: readonly string[];
  readonly watchFors: readonly string[];
  readonly doctorQuestions: readonly string[];
}

export interface EvidenceClaimSource {
  readonly text: string;
  /** Digest of the evidence span supporting the claim (never raw span text). */
  readonly spanDigest: string;
  readonly grade: string;
}

export interface EvidenceSource {
  readonly claims: readonly EvidenceClaimSource[];
}

export interface SharedProjectionSource {
  summaryFor(subjectId: string): Promise<PatientSummarySource | null>;
  evidenceFor(subjectId: string): Promise<EvidenceSource | null>;
}

/** In-memory fixture source keyed by subjectId (tests/host seed data). */
export class MemoryProjectionSource implements SharedProjectionSource {
  readonly #summaries = new Map<string, PatientSummarySource>();
  readonly #evidence = new Map<string, EvidenceSource>();

  constructor(
    init: {
      readonly summaries?: Readonly<Record<string, PatientSummarySource>>;
      readonly evidence?: Readonly<Record<string, EvidenceSource>>;
    } = {},
  ) {
    for (const [subjectId, summary] of Object.entries(init.summaries ?? {})) this.#summaries.set(subjectId, summary);
    for (const [subjectId, evidence] of Object.entries(init.evidence ?? {})) this.#evidence.set(subjectId, evidence);
  }

  async summaryFor(subjectId: string): Promise<PatientSummarySource | null> {
    return this.#summaries.get(subjectId) ?? null;
  }

  async evidenceFor(subjectId: string): Promise<EvidenceSource | null> {
    return this.#evidence.get(subjectId) ?? null;
  }
}
