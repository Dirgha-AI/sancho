import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { bundledRegistry, lookupLanguage } from "@sancho/core";
import { CATALOGS } from "../i18n/catalogs";
import { resolveString } from "../i18n/resolve";
import enStrings from "./strings/en.json";
import { EvidenceBoard } from "./EvidenceBoard";
import {
  evidenceBoardFromBrief,
  evidenceBoardFromBoardPayload,
  highlightedSegments,
  type EvidenceBoardScreenState,
  type LabBriefLike,
} from "./evidenceBoardView";

const EN = enStrings as Readonly<Record<string, { readonly text: string }>>;
const text = (key: string): string => EN[key]?.text ?? key;

const RELEASED: EvidenceBoardScreenState = {
  state: "released",
  boardId: "board-lab-0123456789abcdef",
  status: "pending_clinician",
  sourceLabel: "synthetic",
  claims: [
    {
      id: "claim-1",
      text: "A structured clinic improved walk distance in the fictional trial arm.",
      grade: "B",
      status: "supported",
      gradeReasons: {
        quality: "Randomised trial design in the fictional corpus entry.",
        certainty: "Sample size is not reported in the retrieved record.",
        relevance: "Abstract-level record; relevance not critically appraised.",
        adjustments: ["Retrieval source ceiling applied."],
      },
      spans: [
        {
          text: "improved walk distance",
          level: "synthetic",
          sourceId: "syn-trial-003",
          journal: "Synthetic trial registry",
          year: 2025,
        },
      ],
      stance: {
        supports: [
          {
            sourceId: "syn-trial-003",
            citationShort: "Synthetic trial registry entry, arm B",
            design: "trial",
            population: "adults in the fictional cohort",
            sampleSize: 214,
            year: 2025,
            whyMayDiffer: null,
            span: null,
          },
        ],
        contradicts: [
          {
            sourceId: "syn-paper-004",
            citationShort: "Synthetic cohort paper, results 3",
            design: "observational",
            population: null,
            sampleSize: null,
            year: null,
            whyMayDiffer: "Follow-up differed between the fictional records.",
            span: null,
          },
        ],
        includedTotal: 3,
      },
      counterexamples: ["The fictional trial excluded people who could not attend in person."],
    },
    {
      id: "claim-2",
      text: "A model drafted summary needs checking against a citable source.",
      grade: "U",
      modelSynthesis: true,
      status: "needs_clinician",
      spans: [],
      stance: { supports: [], contradicts: [], includedTotal: 3 },
      counterexamples: [],
    },
  ],
  gaps: [
    {
      id: "gap-1",
      title: "Check: population match is not recorded for this question.",
      whatWouldChangeGrade: "A record stating its population would change this check.",
      clinicianQuestions: [
        "Is this population represented in local guidance, even though no retrieved paper reports it?",
      ],
    },
  ],
  clinicianQuestions: [
    "Should this claim stay flagged needs_clinician, or is there a citable source to add?",
  ],
};

describe("EvidenceBoard (released, clinician tier)", () => {
  const markup = renderToStaticMarkup(<EvidenceBoard text={text} state={RELEASED} tier="clinician" />);

  it("renders the claim, grade distribution with denominators, and reason text", () => {
    expect(markup).toContain("A structured clinic ");
    expect(markup).toContain("in the fictional trial arm.");
    expect(markup).toContain('data-testid="evidence-board-grade-distribution"');
    expect(markup).toContain("Grade");
    expect(markup).toContain("Randomised trial design in the fictional corpus entry.");
    expect(markup).toContain("Sample size is not reported in the retrieved record.");
    expect(markup).toContain("Retrieval source ceiling applied.");
    expect(markup).toContain("Pending clinician review");
  });

  it("wraps only the verified span in a mark element and shows its passage", () => {
    expect(markup).toContain("<mark");
    expect(markup).toContain(">improved walk distance</mark>");
    expect(markup).toContain("Show source passage");
    expect(markup).toContain("synthetic corpus entry");
    expect(markup).toContain("Synthetic trial registry");
  });

  it("shows the no-span form for the model synthesis claim, with a U badge", () => {
    expect(markup).toContain("No source passage");
    expect(markup).toContain("Unable to grade");
    expect(markup).toContain("model synthesis");
    expect(markup).toContain("needs clinician");
  });

  it("renders stance counts with denominators, ordered columns, and row metadata", () => {
    expect(markup).toContain('data-testid="evidence-board-stance-counts"');
    expect(markup).toContain("Supports");
    expect(markup).toContain("Contradicts");
    expect(markup).toContain("Vote count is not weight of evidence");
    expect(markup).toContain("Synthetic trial registry entry, arm B");
    expect(markup).toContain("N = 214");
    expect(markup).toContain("Sample size: not reported");
    expect(markup).toContain("No explanatory difference recorded");
    expect(markup).toContain("Follow-up differed between the fictional records.");
  });

  it("renders counterexamples apart from stance, plus gaps and clinician questions", () => {
    expect(markup).toContain("Counterexamples");
    expect(markup).toContain("excluded people who could not attend in person");
    expect(markup).toContain("Check: population match is not recorded");
    expect(markup).toContain("What would change the grade");
    expect(markup).toContain("Is this population represented in local guidance");
    expect(markup).toContain("Should this claim stay flagged needs_clinician");
  });

  it("shows no percentages and no diagnosis or dose instruction strings", () => {
    expect(markup).not.toContain("%");
    expect(markup).not.toMatch(/\bdiagnosis\b/i);
    expect(markup).not.toMatch(/\byou have\b/i);
    expect(markup).not.toMatch(/\bdose\b/i);
    expect(markup).not.toMatch(/\brecommend/i);
    expect(markup).not.toMatch(/you should take/i);
  });
});

describe("EvidenceBoard (released, patient tier)", () => {
  const markup = renderToStaticMarkup(<EvidenceBoard text={text} state={RELEASED} tier="patient" />);

  it("shows counts with denominators but no grades, reasons, marks, or rows", () => {
    expect(markup).toContain('data-testid="evidence-board-claim-count"');
    expect(markup).toContain('data-testid="evidence-board-stance-counts"');
    expect(markup).toContain('data-testid="evidence-board-gap-count"');
    expect(markup).toContain("Grades are shown on the clinician board.");
    expect(markup).not.toContain("<mark");
    expect(markup).not.toContain("Grade B");
    expect(markup).not.toContain("Grade U");
    expect(markup).not.toContain("Randomised trial design");
    expect(markup).not.toContain("Synthetic trial registry entry, arm B");
    expect(markup).not.toContain("syn-trial-003");
    expect(markup).not.toContain("Is this population represented in local guidance");
    expect(markup).not.toContain("%");
  });
});

describe("EvidenceBoard (withheld / denied / unavailable)", () => {
  it("renders the withheld card and no claim text, even if claims are smuggled in", () => {
    const smuggled = {
      state: "withheld_instability",
      claims: [{ id: "claim-x", text: "SECRETCLAIMTEXT must never render" }],
    } as unknown as EvidenceBoardScreenState;
    const markup = renderToStaticMarkup(<EvidenceBoard text={text} state={smuggled} tier="clinician" />);
    expect(markup).toContain('data-testid="evidence-board-withheld"');
    expect(markup).toContain("Research brief withheld by the twin gate");
    expect(markup).not.toContain("SECRETCLAIMTEXT");
    expect(markup).not.toContain("<article");
  });

  it("renders the consent refusal card only", () => {
    const markup = renderToStaticMarkup(
      <EvidenceBoard
        text={text}
        state={{ state: "denied_consent", denialReason: "missing_consent" }}
        tier="clinician"
      />,
    );
    expect(markup).toContain('data-testid="evidence-board-denied"');
    expect(markup).toContain("no snapshot was built");
    expect(markup).toContain("missing_consent");
    expect(markup).not.toContain("improved walk distance");
    expect(markup).not.toContain("<article");
  });

  it("renders the honest unavailable state for a replay fixture, with no board data", () => {
    const markup = renderToStaticMarkup(
      <EvidenceBoard text={text} state={{ state: "unavailable_replay" }} tier="patient" />,
    );
    expect(markup).toContain('data-testid="evidence-board-unavailable"');
    expect(markup).toContain("Board not available for this replay fixture");
    expect(markup).not.toContain("<article");
    expect(markup).not.toContain("improved walk distance");
  });
});

describe("evidenceBoardFromBrief (PR3 gating)", () => {
  const releasedBrief: LabBriefLike = {
    status: "released",
    boardId: "board-lab-0123456789abcdef",
    disclaimer: "Research synthesis \u2014 non-diagnostic, requires clinician verification",
    retrieval: { source: "synthetic", status: "ok", hitCount: 1 },
    claims: [
      {
        id: "claim-1",
        claim: "Structured review improved follow-up attendance in the fictional cohort.",
        grade: "A",
        status: "supported",
        citations: ["syn-guideline-001"],
        counterexamples: ["Single fictional cohort."],
      },
      {
        id: "claim-2",
        claim: "A drafted line without a citable source.",
        grade: "model_synthesis",
        status: "needs_clinician",
        citations: [],
        counterexamples: ["No external source resolves this claim."],
      },
    ],
  };

  it("builds a released view only when a boardId is present, mapping model_synthesis to U", () => {
    const board = evidenceBoardFromBrief(releasedBrief);
    expect(board.state).toBe("released");
    if (board.state !== "released") throw new Error("expected released board");
    expect(board.boardId).toBe("board-lab-0123456789abcdef");
    expect(board.claims[0]?.grade).toBe("A");
    expect(board.claims[0]?.stance?.supports).toHaveLength(1);
    expect(board.claims[0]?.stance?.includedTotal).toBe(1);
    expect(board.claims[1]?.grade).toBe("U");
    expect(board.claims[1]?.modelSynthesis).toBe(true);
    expect(board.claims[1]?.spans).toEqual([]);
  });

  it("renders no mark for a real brief, because no producer emits spans yet", () => {
    const markup = renderToStaticMarkup(
      <EvidenceBoard text={text} state={evidenceBoardFromBrief(releasedBrief)} tier="clinician" />,
    );
    expect(markup).toContain("Structured review improved follow-up attendance");
    expect(markup).not.toContain("<mark");
    expect(markup).toContain("No source passage");
    expect(markup).toContain("syn-guideline-001");
  });

  it("is unavailable for a released brief without a boardId (no pack wiring)", () => {
    const { boardId: _boardId, ...withoutBoard } = releasedBrief;
    expect(evidenceBoardFromBrief(withoutBoard).state).toBe("unavailable_board");
  });

  it("drops claims on withheld and denied briefs even when present", () => {
    expect(
      evidenceBoardFromBrief({ ...releasedBrief, status: "withheld_instability" }).state,
    ).toBe("withheld_instability");
    const denied = evidenceBoardFromBrief({
      ...releasedBrief,
      status: "denied_consent",
      denialReason: "missing_consent",
    });
    expect(denied.state).toBe("denied_consent");
    if (denied.state !== "denied_consent") throw new Error("expected denied board");
    expect(denied.denialReason).toBe("missing_consent");
    expect("claims" in denied).toBe(false);
  });

  it("is unavailable-replay when there is no brief (the demo fixture path)", () => {
    expect(evidenceBoardFromBrief(null).state).toBe("unavailable_replay");
    expect(evidenceBoardFromBrief(undefined).state).toBe("unavailable_replay");
  });
});

describe("EvidenceBoard receipt line (PR5)", () => {
  const withReceipt: EvidenceBoardScreenState = {
    ...(RELEASED as Extract<EvidenceBoardScreenState, { state: "released" }>),
    receipt: { keyLabel: "pinned:0123456789abcdef" },
  };

  it("shows the verified line with the key label on the clinician tier", () => {
    const markup = renderToStaticMarkup(<EvidenceBoard text={text} state={withReceipt} tier="clinician" />);
    expect(markup).toContain('data-testid="evidence-board-receipt"');
    expect(markup).toContain("Verified board receipt");
    expect(markup).toContain("pinned:0123456789abcdef");
    expect(markup).not.toContain("Unreceipted legacy board");
  });

  it("shows plain words only on the patient tier (no key label or crypto terms)", () => {
    const markup = renderToStaticMarkup(<EvidenceBoard text={text} state={withReceipt} tier="patient" />);
    expect(markup).toContain("Verified board receipt");
    expect(markup).not.toContain("pinned:0123456789abcdef");
    expect(markup).not.toMatch(/ed25519|signature|payload digest/i);
  });

  it("shows the unreceipted legacy line when no receipt is present", () => {
    const markup = renderToStaticMarkup(<EvidenceBoard text={text} state={RELEASED} tier="clinician" />);
    expect(markup).toContain("Unreceipted legacy board");
    expect(markup).not.toContain("Verified board receipt");
  });

  it("passes the receipt through both adapters and keeps signatures out of the view", () => {
    const fromBrief = evidenceBoardFromBrief({
      status: "released",
      boardId: "board-lab-0123456789abcdef",
      receipt: { keyLabel: "ephemeral:0123456789abcdef", signature: "SECRET-SIGNATURE" },
      claims: [],
    });
    expect(fromBrief.state).toBe("released");
    if (fromBrief.state !== "released") throw new Error("expected released board");
    expect(fromBrief.receipt).toEqual({ keyLabel: "ephemeral:0123456789abcdef" });
    expect(JSON.stringify(fromBrief)).not.toContain("SECRET-SIGNATURE");

    const fromPayload = evidenceBoardFromBoardPayload({
      boardId: "board-lab-0123456789abcdef",
      status: "pending_clinician",
      receipt: { keyLabel: "pinned:fedcba9876543210", signature: "SECRET-SIGNATURE-2" },
      claims: [],
    });
    expect(fromPayload.state).toBe("released");
    if (fromPayload.state !== "released") throw new Error("expected released board");
    expect(fromPayload.receipt).toEqual({ keyLabel: "pinned:fedcba9876543210" });
    expect(JSON.stringify(fromPayload)).not.toContain("SECRET-SIGNATURE-2");
  });
});

describe("EvidenceBoard follow-up questions (PR6)", () => {
  const CONFIRMED_TEXT = "Is there local guideline or formulary context for this question?";
  const DRAFT_TEXT = "Should this claim stay flagged needs_clinician, or is there a citable source to add?";
  const withFollowUps = (followUps: { id: string; text: string; status: "draft" | "confirmed" }[]): EvidenceBoardScreenState => ({
    ...(RELEASED as Extract<EvidenceBoardScreenState, { state: "released" }>),
    followUps,
  });

  it("shows confirmed questions to the patient and hides drafts entirely", () => {
    const markup = renderToStaticMarkup(
      <EvidenceBoard
        text={text}
        state={withFollowUps([
          { id: "fu-1", text: CONFIRMED_TEXT, status: "confirmed" },
          { id: "fu-2", text: DRAFT_TEXT, status: "draft" },
        ])}
        tier="patient"
      />,
    );
    expect(markup).toContain('data-testid="evidence-board-followups"');
    expect(markup).toContain("Questions your doctor wants to ask you");
    expect(markup).toContain(CONFIRMED_TEXT);
    expect(markup).not.toContain(DRAFT_TEXT);
  });

  it("renders no follow-up box at all to the patient when nothing is confirmed", () => {
    const draftOnly = renderToStaticMarkup(
      <EvidenceBoard
        text={text}
        state={withFollowUps([{ id: "fu-2", text: DRAFT_TEXT, status: "draft" }])}
        tier="patient"
      />,
    );
    expect(draftOnly).not.toContain('data-testid="evidence-board-followups"');
    expect(draftOnly).not.toContain("Questions your doctor wants to ask you");
    expect(draftOnly).not.toContain(DRAFT_TEXT);

    const none = renderToStaticMarkup(<EvidenceBoard text={text} state={RELEASED} tier="patient" />);
    expect(none).not.toContain('data-testid="evidence-board-followups"');
  });

  it("shows drafts and confirmed with status words on the clinician tier", () => {
    const markup = renderToStaticMarkup(
      <EvidenceBoard
        text={text}
        state={withFollowUps([
          { id: "fu-1", text: CONFIRMED_TEXT, status: "confirmed" },
          { id: "fu-2", text: DRAFT_TEXT, status: "draft" },
        ])}
        tier="clinician"
      />,
    );
    expect(markup).toContain("Follow-up questions");
    expect(markup).toContain(CONFIRMED_TEXT);
    expect(markup).toContain(DRAFT_TEXT);
    expect(markup).toContain("Confirmed");
    expect(markup).toContain("Draft");
    // The patient heading is not used on the clinician tier.
    expect(markup).not.toContain("Questions your doctor wants to ask you");
  });

  it("passes follow-ups through the board-payload adapter, unknown status treated as draft", () => {
    const board = evidenceBoardFromBoardPayload({
      boardId: "board-lab-0123456789abcdef",
      status: "pending_clinician",
      claims: [],
      followUps: [
        { id: "fu-1", text: CONFIRMED_TEXT, status: "confirmed" },
        { id: "fu-2", text: DRAFT_TEXT, status: "something-else" },
      ],
    });
    expect(board.state).toBe("released");
    if (board.state !== "released") throw new Error("expected released board");
    expect(board.followUps).toEqual([
      { id: "fu-1", text: CONFIRMED_TEXT, status: "confirmed" },
      { id: "fu-2", text: DRAFT_TEXT, status: "draft" },
    ]);
    const markup = renderToStaticMarkup(<EvidenceBoard text={text} state={board} tier="patient" />);
    expect(markup).toContain(CONFIRMED_TEXT);
    expect(markup).not.toContain(DRAFT_TEXT);
  });
});

describe("server enrichment passthrough (API shape)", () => {
  const enrichedBrief: LabBriefLike = {
    status: "released",
    boardId: "board-lab-0123456789abcdef",
    claims: [
      {
        id: "claim-1",
        claim: "Synthetic guideline: check a full blood count before referral.",
        grade: "A",
        status: "supported",
        citations: ["syn-guideline-001"],
        counterexamples: ["The fictional guideline assumes no acute infection."],
        spans: [
          {
            text: "check a full blood count",
            start: 21,
            end: 45,
            textDigest: "0".repeat(64),
            level: "synthetic",
            sourceId: "syn-guideline-001",
          },
        ],
        stance: {
          supports: [
            {
              sourceId: "syn-guideline-001",
              citationShort: "Synthetic guideline, section 4.2",
              design: "guideline",
              population: null,
              sampleSize: null,
              year: null,
              whyMayDiffer: null,
              span: null,
            },
          ],
          contradicts: [],
          mentions: [],
          includedTotal: 1,
        },
        gradeReasons: {
          quality: "Strongest cited synthetic entry is a guideline (grade A).",
          certainty: "Sample size / interval not reported in the retrieved record.",
          relevance: "Synthetic corpus entry; population match not critically appraised.",
          adjustments: [],
        },
      },
    ],
    gaps: [
      {
        id: "gap-single-design",
        kind: "single_design",
        title: "Citable rows share one design class.",
        clinicianQuestions: ["Is there included evidence of a different design class for this question?"],
      },
    ],
    clinicianQuestions: ["Is there included evidence of a different design class for this question?"],
  };

  it("passes spans/stance/reasons/gaps through the brief adapter and renders a mark", () => {
    const board = evidenceBoardFromBrief(enrichedBrief);
    const markup = renderToStaticMarkup(<EvidenceBoard text={text} state={board} tier="clinician" />);
    expect(markup).toContain("<mark");
    expect(markup).toContain(">check a full blood count</mark>");
    expect(markup).toContain("Strongest cited synthetic entry is a guideline (grade A).");
    expect(markup).toContain("Synthetic guideline, section 4.2");
    expect(markup).toContain("Citable rows share one design class.");
    expect(markup).toContain("Is there included evidence of a different design class");
  });

  it("maps an enriched board payload (text field, U grade) to a released view", () => {
    const board = evidenceBoardFromBoardPayload({
      boardId: "board-lab-0123456789abcdef",
      status: "pending_clinician",
      claims: [
        {
          id: "claim-9",
          text: "A drafted line without a citable source.",
          grade: "U",
          status: "needs_clinician",
          modelSynthesis: true,
          citations: [],
          counterexamples: [],
          spans: [],
          stance: { supports: [], contradicts: [], mentions: [], includedTotal: 0 },
        },
      ],
      gaps: [],
      clinicianQuestions: [],
    });
    expect(board.state).toBe("released");
    if (board.state !== "released") throw new Error("expected released board");
    expect(board.claims[0]?.grade).toBe("U");
    expect(board.claims[0]?.modelSynthesis).toBe(true);
    const markup = renderToStaticMarkup(<EvidenceBoard text={text} state={board} tier="clinician" />);
    expect(markup).toContain("Unable to grade");
    expect(markup).not.toContain("<mark");
  });

  it("maps a digests-only board payload (no claims field) to the honest unavailable state", () => {
    const board = evidenceBoardFromBoardPayload({
      boardId: "board-lab-0123456789abcdef",
      status: "pending_clinician",
    });
    expect(board.state).toBe("unavailable_board");
    const markup = renderToStaticMarkup(<EvidenceBoard text={text} state={board} tier="clinician" />);
    expect(markup).toContain('data-testid="evidence-board-unavailable"');
    expect(markup).not.toContain("<article");
  });
});

describe("highlightedSegments", () => {
  it("honours exact offsets and falls back to a literal search", () => {
    const claim = "one two three";
    expect(highlightedSegments(claim, { text: "two", start: 4, end: 7 })).toEqual({
      before: "one ",
      marked: "two",
      after: " three",
    });
    expect(highlightedSegments(claim, { text: "two", start: 0, end: 3 })).toEqual({
      before: "one ",
      marked: "two",
      after: " three",
    });
  });

  it("returns null when the span does not occur in the claim", () => {
    expect(highlightedSegments("one two three", { text: "four" })).toBeNull();
    expect(highlightedSegments("one two three", { text: "" })).toBeNull();
    expect(highlightedSegments("one two three", null)).toBeNull();
  });
});

describe("board i18n catalogs", () => {
  it("has board keys in en (reviewed) and every non-English locale (machine_draft)", () => {
    const boardKeys = Object.keys(EN).filter((key) => key.startsWith("research.board."));
    expect(boardKeys.length).toBeGreaterThan(0);
    for (const tag of ["en", "hi", "hi-Latn", "ta", "ar", "fr", "es"] as const) {
      const catalog = CATALOGS.get(tag);
      expect(catalog, tag).toBeDefined();
      for (const key of boardKeys) {
        const entry = catalog?.[key];
        expect(entry, `${tag}:${key}`).toBeDefined();
        if (tag === "en") expect(entry?.review).toBe("reviewed");
        else {
          expect(entry?.review, `${tag}:${key}`).toBe("machine_draft");
          expect(entry?.text, `${tag}:${key}`).not.toBe("");
        }
      }
    }
  });

  it("uses localized machine_draft copy for a ta board key", () => {
    const ta = lookupLanguage(bundledRegistry, "ta");
    const result = resolveString("research.board.withheldTitle", ta, bundledRegistry, CATALOGS, () => undefined);
    expect(result.text).not.toBe(EN["research.board.withheldTitle"]?.text);
    expect(result.source).toBe("active");
    expect(result.draft).toBe(true);
  });
});
