/**
 * Clinician dispute persistence + patient re-ask derivation (inbox PR3).
 *
 * A dispute never mutates the patient's original words. It overlays a
 * status on the fact *projection*; the stored fact text is only ever read.
 * Lifecycle: `open` (clinician filed it, patient sees nothing) →
 * `reask_sent` (clinician deliberately sent it; only now is it patient-
 * visible) → `resolved` (patient answered). A corrected answer is kept
 * as a new version alongside the original, which stays verbatim in
 * history. The store is append-only apart from these forward transitions;
 * the memory implementation here is the PR3 stand-in for a durable store.
 */

export type DisputeStatus = "open" | "reask_sent" | "resolved";
export type PatientAnswerKind = "confirmed" | "corrected";

export interface PatientAnswer {
  readonly kind: PatientAnswerKind;
  /** Corrected words as spoken/entered by the patient. Required for `corrected`. */
  readonly words?: string;
  readonly atISO: string;
}

export interface DisputeRecord {
  readonly id: string;
  readonly caseId: string;
  readonly factId: string;
  readonly byRole: "clinician";
  readonly reasonText?: string;
  readonly atISO: string;
  readonly status: DisputeStatus;
  readonly answer?: PatientAnswer;
}

export interface NewDispute {
  readonly caseId: string;
  readonly factId: string;
  readonly byRole: "clinician";
  readonly reasonText?: string;
  readonly atISO: string;
}

export interface DisputeStore {
  append(input: NewDispute): DisputeRecord;
  get(id: string): DisputeRecord | undefined;
  listByCase(caseId: string): readonly DisputeRecord[];
  /** open → reask_sent. Throws when the dispute is not open. */
  sendReask(id: string): DisputeRecord;
  /** reask_sent → resolved, recording the patient answer. Throws otherwise. */
  recordPatientAnswer(id: string, answer: PatientAnswer): DisputeRecord;
}

/** In-memory append-only store. Ids are sequential (`dispute-1`, …) unless injected. */
export class MemoryDisputeStore implements DisputeStore {
  private readonly records: DisputeRecord[] = [];
  private counter = 0;

  constructor(private readonly nextId: () => string = () => `dispute-${(this.counter += 1)}`) {}

  append(input: NewDispute): DisputeRecord {
    const record: DisputeRecord = {
      id: this.nextId(),
      caseId: input.caseId,
      factId: input.factId,
      byRole: input.byRole,
      ...(input.reasonText !== undefined && input.reasonText.trim() !== ""
        ? { reasonText: input.reasonText }
        : {}),
      atISO: input.atISO,
      status: "open",
    };
    this.records.push(record);
    return record;
  }

  get(id: string): DisputeRecord | undefined {
    return this.records.find((record) => record.id === id);
  }

  listByCase(caseId: string): readonly DisputeRecord[] {
    return this.records.filter((record) => record.caseId === caseId);
  }

  sendReask(id: string): DisputeRecord {
    const index = this.records.findIndex((record) => record.id === id);
    const current = this.records[index];
    if (current === undefined) throw new Error(`dispute not found: ${id}`);
    if (current.status !== "open") throw new Error(`dispute ${id} is not open`);
    const updated: DisputeRecord = { ...current, status: "reask_sent" };
    this.records[index] = updated;
    return updated;
  }

  recordPatientAnswer(id: string, answer: PatientAnswer): DisputeRecord {
    const index = this.records.findIndex((record) => record.id === id);
    const current = this.records[index];
    if (current === undefined) throw new Error(`dispute not found: ${id}`);
    if (current.status !== "reask_sent") throw new Error(`dispute ${id} has not been sent`);
    if (answer.kind === "corrected" && (answer.words === undefined || answer.words.trim() === "")) {
      throw new Error("corrected answer requires the patient's new words");
    }
    const updated: DisputeRecord = { ...current, status: "resolved", answer };
    this.records[index] = updated;
    return updated;
  }
}

/** Convenience constructor used by the mirror panel dispute flow. */
export function fileDispute(store: DisputeStore, input: NewDispute): DisputeRecord {
  return store.append(input);
}

// ---------------------------------------------------------------------------
// Fact projection: dispute status overlaid, original words never mutated.
// ---------------------------------------------------------------------------

export interface DisputeFactLike {
  readonly id: string;
  /** Verbatim patient words; read-only here. */
  readonly originalText?: string;
  readonly text?: string;
  readonly value?: string;
}

export type FactDisputeStatus =
  | "none"
  | "disputed_pending_reask"
  | "reask_sent"
  | "confirmed_by_patient"
  | "corrected";

export interface FactVersion {
  readonly version: number;
  readonly words: string;
  readonly status: FactDisputeStatus;
}

export interface FactProjection {
  readonly factId: string;
  /** The patient's original words, byte-identical to the stored fact. */
  readonly originalWords: string;
  /** Words to show now: corrected words after a corrected answer, else the originals. */
  readonly currentWords: string;
  readonly version: number;
  readonly disputeStatus: FactDisputeStatus;
  readonly history: readonly FactVersion[];
}

export function originalWordsOf(fact: DisputeFactLike): string {
  return fact.originalText ?? fact.text ?? fact.value ?? "";
}

/**
 * Projects one fact with its dispute overlay. Pure: returns new objects,
 * the input fact is never written to. A resolved corrected answer appends
 * version 2 (corrected words) while version 1 keeps the originals verbatim.
 */
export function projectFactWithDisputes(
  fact: DisputeFactLike,
  disputesForFact: readonly DisputeRecord[],
): FactProjection {
  const originalWords = originalWordsOf(fact);
  const latest = disputesForFact.at(-1);
  if (latest === undefined) {
    return {
      factId: fact.id,
      originalWords,
      currentWords: originalWords,
      version: 1,
      disputeStatus: "none",
      history: [{ version: 1, words: originalWords, status: "none" }],
    };
  }
  if (latest.status === "open") {
    return {
      factId: fact.id,
      originalWords,
      currentWords: originalWords,
      version: 1,
      disputeStatus: "disputed_pending_reask",
      history: [{ version: 1, words: originalWords, status: "disputed_pending_reask" }],
    };
  }
  if (latest.status === "reask_sent") {
    return {
      factId: fact.id,
      originalWords,
      currentWords: originalWords,
      version: 1,
      disputeStatus: "reask_sent",
      history: [{ version: 1, words: originalWords, status: "reask_sent" }],
    };
  }
  const answer = latest.answer;
  if (answer?.kind === "corrected") {
    const correctedWords = answer.words ?? originalWords;
    return {
      factId: fact.id,
      originalWords,
      currentWords: correctedWords,
      version: 2,
      disputeStatus: "corrected",
      history: [
        { version: 1, words: originalWords, status: "none" },
        { version: 2, words: correctedWords, status: "corrected" },
      ],
    };
  }
  return {
    factId: fact.id,
    originalWords,
    currentWords: originalWords,
    version: 2,
    disputeStatus: "confirmed_by_patient",
    history: [
      { version: 1, words: originalWords, status: "none" },
      { version: 2, words: originalWords, status: "confirmed_by_patient" },
    ],
  };
}

// ---------------------------------------------------------------------------
// Re-ask derivation (pure): only deliberately sent disputes are patient-visible.
// ---------------------------------------------------------------------------

export interface ReaskItem {
  readonly disputeId: string;
  readonly factId: string;
  readonly questionText: string;
  readonly status: DisputeStatus;
}

/**
 * Patient-tier projection: disputes in `reask_sent` only. Question text is
 * the clinician's stored `reasonText` verbatim when present, else the
 * template `Is this still correct: <original fact words>?`.
 */
export function deriveReaskItems(
  disputes: readonly DisputeRecord[],
  facts: readonly DisputeFactLike[],
): readonly ReaskItem[] {
  const byId = new Map(facts.map((fact) => [fact.id, fact]));
  const items: ReaskItem[] = [];
  for (const dispute of disputes) {
    if (dispute.status !== "reask_sent") continue;
    const fact = byId.get(dispute.factId);
    const questionText =
      dispute.reasonText !== undefined && dispute.reasonText.trim() !== ""
        ? dispute.reasonText
        : `Is this still correct: ${fact !== undefined ? originalWordsOf(fact) : ""}?`;
    items.push({
      disputeId: dispute.id,
      factId: dispute.factId,
      questionText,
      status: dispute.status,
    });
  }
  return items;
}

/** Alias making the patient-tier intent explicit at call sites. */
export const patientVisibleReaskItems = deriveReaskItems;

/** Open-dispute count per case id, for inbox chips (counts only). */
export function openDisputeCounts(
  disputes: readonly DisputeRecord[],
): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const dispute of disputes) {
    if (dispute.status !== "open") continue;
    counts[dispute.caseId] = (counts[dispute.caseId] ?? 0) + 1;
  }
  return counts;
}
