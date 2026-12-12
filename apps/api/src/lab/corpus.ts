/**
 * Built-in SYNTHETIC corpus for the Lab engine.
 *
 * Every entry here is fictional. Titles, citations and claim texts were invented for
 * this module so the pipeline can be exercised end to end without pretending to have
 * searched real literature. Nothing in this file may be presented as a real guideline,
 * trial or paper. Live literature retrieval is not part of this module yet.
 *
 * An entry is citable by the service only through its `id`. A retriever that returns
 * an id outside the corpus cannot manufacture a citation: the service downgrades the
 * claim to `model_synthesis` instead (see service.ts).
 */

export type LabCorpusKind = "guideline" | "trial" | "paper";

/** Evidence strength of a synthetic entry: A strongest, C weakest of the citable grades. */
export type LabCorpusGrade = "A" | "B" | "C";

export interface LabCorpusEntry {
  /** Stable corpus id. This id is the only citation token a claim may carry. */
  readonly id: string;
  readonly kind: LabCorpusKind;
  /** Fictional title. Always prefixed so a reader cannot mistake it for a real source. */
  readonly title: string;
  /** Human-readable locator, again explicitly synthetic. */
  readonly citation: string;
  /** The exact claim text a cited Lab claim inherits from this entry. */
  readonly claimText: string;
  readonly grade: LabCorpusGrade;
  readonly counterexamples: readonly string[];
  /** Lowercase keyword stems used by the default keyword-overlap retriever. */
  readonly keywords: readonly string[];
}

export const SYNTHETIC_CORPUS: readonly LabCorpusEntry[] = [
  {
    id: "syn-guideline-breathlessness-workup-001",
    kind: "guideline",
    title: "SYNTHETIC guideline (fictional): persistent breathlessness workup, section 4.2",
    citation: "Synthetic guideline, section 4.2 (fictional corpus entry syn-guideline-breathlessness-workup-001)",
    claimText:
      "Synthetic guideline: check a full blood count and iron study before referral when breathlessness persists and the chest radiograph is normal.",
    grade: "A",
    counterexamples: [
      "The synthetic guideline assumes no acute infection, and the snapshot does not rule one out.",
    ],
    keywords: ["breathlessness", "radiograph", "iron", "blood", "persistent"],
  },
  {
    id: "syn-guideline-oxygen-002",
    kind: "guideline",
    title: "SYNTHETIC guideline (fictional): long-term oxygen, section 9.1",
    citation: "Synthetic guideline, oxygen section 9.1 (fictional corpus entry syn-guideline-oxygen-002)",
    claimText:
      "Synthetic guideline: do not start long-term oxygen without documented hypoxaemia.",
    grade: "A",
    counterexamples: ["Applies to long-term oxygen, not to emergency oxygen."],
    keywords: ["oxygen", "hypoxaemia", "desaturation"],
  },
  {
    id: "syn-trial-breathlessness-clinic-003",
    kind: "trial",
    title: "SYNTHETIC trial registry entry (fictional): structured breathlessness clinic, arm B",
    citation: "Synthetic trial registry entry, arm B (fictional corpus entry syn-trial-breathlessness-clinic-003)",
    claimText:
      "Synthetic trial: a 12-week structured breathlessness clinic improved six-minute walk distance compared with usual care in the trial arm.",
    grade: "B",
    counterexamples: ["The synthetic trial excluded people who could not attend in person."],
    keywords: ["breathlessness", "clinic", "walk", "structured"],
  },
  {
    id: "syn-paper-desaturation-004",
    kind: "paper",
    title: "SYNTHETIC cohort paper (fictional): nocturnal desaturation, results 3",
    citation: "Synthetic cohort paper, results 3 (fictional corpus entry syn-paper-desaturation-004)",
    claimText:
      "Synthetic paper: nocturnal oxygen saturation below 88% for more than five minutes was associated with worse outcomes in one retrospective cohort.",
    grade: "C",
    counterexamples: ["Retrospective and not adjusted for sleep apnoea in this fictional cohort."],
    keywords: ["nocturnal", "desaturation", "saturation", "oxygen"],
  },
  {
    id: "syn-paper-case-series-005",
    kind: "paper",
    title: "SYNTHETIC case series (fictional): breathlessness episodes after a structured clinic",
    citation: "Synthetic case series, discussion (fictional corpus entry syn-paper-case-series-005)",
    claimText:
      "Synthetic case series: a nine-person case series reported fewer breathlessness episodes after a structured clinic.",
    grade: "C",
    counterexamples: ["No control group and only nine participants in this fictional series."],
    keywords: ["breathlessness", "episodes", "clinic", "case"],
  },
  {
    id: "syn-guideline-diabetes-review-006",
    kind: "guideline",
    title: "SYNTHETIC guideline (fictional): diabetes laboratory review interval",
    citation: "Synthetic guideline, diabetes review (fictional corpus entry syn-guideline-diabetes-review-006)",
    claimText:
      "Synthetic guideline: review glycaemic laboratory markers at a planned interval rather than ad hoc when diabetes is under regular follow-up.",
    grade: "B",
    counterexamples: ["The interval in this fictional guideline does not replace an individual care plan."],
    keywords: ["diabetes", "glycaemic", "laboratory", "hba1c"],
  },
  {
    id: "syn-paper-medication-review-007",
    kind: "paper",
    title: "SYNTHETIC paper (fictional): medication reconciliation in polypharmacy",
    citation: "Synthetic paper, medication review (fictional corpus entry syn-paper-medication-review-007)",
    claimText:
      "Synthetic paper: structured medication reconciliation reduced duplicate therapy entries in one fictional polypharmacy cohort.",
    grade: "C",
    counterexamples: ["Single fictional cohort; effects on outcomes were not measured."],
    keywords: ["medication", "reconciliation", "polypharmacy", "duplicate"],
  },
];

/** One retrieval hit. The service resolves `entryId` against its corpus; unknown ids are downgraded. */
export interface LabRetrievalHit {
  readonly entryId: string;
  readonly score: number;
}

/** The query a retriever receives: the de-identified snapshot plus the joined clinical text. */
export interface LabRetrievalQuery {
  readonly text: string;
  readonly question: string;
}

/**
 * Injected retrieval boundary. The default implementation searches the synthetic corpus
 * by keyword overlap ONLY; there is no live literature retriever in this module. An
 * injected retriever must return corpus ids, never free-text citations the service
 * cannot verify. Unknown ids are downgraded to `model_synthesis` by the service.
 */
export interface LabRetriever {
  search(query: LabRetrievalQuery): readonly LabRetrievalHit[] | Promise<readonly LabRetrievalHit[]>;
}

/** Lowercase alphanumeric tokens of a text, in order, without duplicates removed. */
export function tokenizeLabText(text: string): readonly string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

/**
 * Deterministic keyword-overlap retriever over a fixed corpus. Score is the number of
 * distinct entry keywords present in the query text. Ordering is score descending,
 * then entry id ascending, so repeated runs return identical hits.
 * This searches the synthetic corpus only; its hits are labelled synthetic downstream.
 */
export function createKeywordRetriever(
  corpus: readonly LabCorpusEntry[] = SYNTHETIC_CORPUS,
): LabRetriever {
  return {
    search(query: LabRetrievalQuery): readonly LabRetrievalHit[] {
      const tokens = new Set(tokenizeLabText(`${query.text} ${query.question}`));
      const hits: LabRetrievalHit[] = [];
      for (const entry of corpus) {
        let score = 0;
        for (const keyword of entry.keywords) {
          if (tokens.has(keyword.toLowerCase())) score += 1;
        }
        if (score > 0) hits.push({ entryId: entry.id, score });
      }
      return hits.sort((left, right) => {
        if (right.score !== left.score) return right.score - left.score;
        return left.entryId < right.entryId ? -1 : left.entryId > right.entryId ? 1 : 0;
      });
    },
  };
}

/** The default retriever used when the caller injects none: synthetic corpus only. */
export const defaultLabRetriever: LabRetriever = createKeywordRetriever(SYNTHETIC_CORPUS);
