import { generateSigningKeyPair } from "@sancho/governance";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import {
  FollowUpQuestionsError,
  InMemoryEvidenceBoardStore,
  confirmFollowUpQuestions,
  createEvidenceBoardRecord,
  deriveFollowUpQuestions,
  enrichStoredBoard,
  projectBoardFollowUps,
  runAnchorHook,
  runResearchBrief,
  unavailableAnchorHook,
  buildLabEvidencePack,
  type LabEngineDeps,
  type StoredEvidenceBoard,
} from "../src/lab/index.js";
import { SYNTHETIC_CORPUS } from "../src/lab/corpus.js";
import type { ConsentEdgeV2 } from "@sancho/core";
import type { ResearchBriefInput } from "../src/lab/service.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { labTextDigest } from "../src/lab/board-enrichment.js";

// Every value here is synthetic. No real patient data is used.
const CASE_ID = "3f6d9a2e-7b1c-4e8a-9c2d-5a4b3c2d1e0f";
const CONSENT_ID = "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SUBJECT_ID = "subject-synthetic-zara-001";
const PROVIDER = "sancho-lab";
const AT = "2026-11-25T10:00:00.000Z";
const SECRET = "synthetic-lab-pseudonym-secret";
const ORG = "org-followup-test";
const JWT_SECRET = "synthetic-jwt-secret-0123456789abcdef";
const NOW = Date.parse("2026-11-30T12:00:00.000Z");

const ONLY_UNGRADABLE_Q1 =
  "Is there local guideline or formulary context for this question that the retrieved set does not cover?";
const ONLY_UNGRADABLE_Q2 =
  "Should this claim stay flagged needs_clinician, or is there a citable source to add?";
const SINGLE_DESIGN_Q =
  "Is there included evidence of a different design class for this question, or is the single class expected here?";

function consentEdge(overrides: Partial<ConsentEdgeV2> = {}): ConsentEdgeV2 {
  return {
    consent_id: CONSENT_ID,
    subject_id: SUBJECT_ID,
    case_id: CASE_ID,
    granted_by: SUBJECT_ID,
    granted_to_provider: PROVIDER,
    purpose: "research",
    scope: ["research_personal"],
    granted_at: "2026-11-01T10:00:00.000Z",
    expires_at: null,
    withdrawn_at: null,
    notice_version: "v1",
    evidence_digest: "synthetic-consent-digest",
    ...overrides,
  };
}

function engineInput(overrides: Partial<ResearchBriefInput> = {}): ResearchBriefInput {
  return {
    caseRecord: {
      id: CASE_ID,
      ageYears: 45,
      conditions: ["persistent breathlessness"],
      medications: ["synthetic medication review due"],
      labs: [{ name: "chest radiograph", value: "normal", at: "2026-11-20" }],
      notes: ["Patient reports breathlessness walking to the kitchen."],
    },
    subjectId: SUBJECT_ID,
    consentEdge: consentEdge(),
    provider: PROVIDER,
    at: AT,
    question: "Does a structured breathlessness clinic help persistent breathlessness?",
    ...overrides,
  };
}

/** Builds a released stored board from a real engine brief (pack proves released), filed in a fresh store. */
async function storedBoardFromBrief(
  brief: Awaited<ReturnType<typeof runResearchBrief>>,
  store: InMemoryEvidenceBoardStore,
): Promise<StoredEvidenceBoard> {
  expect(brief.status).toBe("released");
  const pack = buildLabEvidencePack({
    brief,
    corpus: SYNTHETIC_CORPUS,
    caseId: CASE_ID,
    tenantId: ORG,
    consentDigest: "a".repeat(64),
    at: AT,
    keyPair: generateSigningKeyPair(),
  });
  const anchor = await runAnchorHook(unavailableAnchorHook, {
    boardId: `board-${brief.briefId}`,
    briefDigest: "0".repeat(64),
    packDigest: pack.manifest_sha256,
    createdAt: AT,
  });
  const board = createEvidenceBoardRecord({
    brief,
    expectedCaseRef: brief.caseRef,
    organizationId: ORG,
    consentScope: "research_personal",
    pack,
    anchor,
    createdAt: AT,
  });
  const stored: StoredEvidenceBoard = { board, pack };
  await store.put(stored);
  return stored;
}

async function modelOnlyBoard(store: InMemoryEvidenceBoardStore): Promise<StoredEvidenceBoard> {
  const brief = await runResearchBrief(
    engineInput({ draftClaims: [{ text: "Only a drafted line, with nothing citable." }] }),
    { pseudonymSecret: SECRET, retriever: { search: () => [] } },
  );
  return storedBoardFromBrief(brief, store);
}

const CLINICIAN = { clinicianId: "clinician-synthetic-1", role: "clinician" } as const;

describe("deriveFollowUpQuestions", () => {
  it("derives verbatim drafts from only_ungradable gaps with stable deduped ids", async () => {
    const store = new InMemoryEvidenceBoardStore();
    const stored = await modelOnlyBoard(store);
    const drafts = deriveFollowUpQuestions(stored, SYNTHETIC_CORPUS);
    expect(drafts.map((draft) => draft.text)).toEqual([ONLY_UNGRADABLE_Q1, ONLY_UNGRADABLE_Q2]);
    for (const draft of drafts) {
      expect(draft.status).toBe("draft");
      expect(draft.sourceClaimIds).toEqual(["claim-1"]);
      expect(draft.sourceSpanDigests).toEqual([]);
      expect(draft.id).toMatch(/^fu-[0-9a-f]{16}$/);
    }
    // Verbatim: texts are exactly the stored templates the board read carries.
    expect(enrichStoredBoard(stored, SYNTHETIC_CORPUS).clinicianQuestions).toEqual(
      drafts.map((draft) => draft.text),
    );
    // Stable ids + dedupe: re-derivation is identical, ids unique.
    const again = deriveFollowUpQuestions(stored, SYNTHETIC_CORPUS);
    expect(again).toEqual(drafts);
    expect(new Set(drafts.map((draft) => draft.id)).size).toBe(drafts.length);
  });

  it("derives single_design questions carrying the source claims' span digests", async () => {
    const store = new InMemoryEvidenceBoardStore();
    const brief = await runResearchBrief(
      engineInput({
        draftClaims: [
          { text: "Drafted line backed by the oxygen guideline.", citations: ["syn-guideline-oxygen-002"] },
          { text: "Drafted line backed by the diabetes guideline.", citations: ["syn-guideline-diabetes-review-006"] },
        ],
      }),
      { pseudonymSecret: SECRET, retriever: { search: () => [] } },
    );
    const stored = await storedBoardFromBrief(brief, store);
    const drafts = deriveFollowUpQuestions(stored, SYNTHETIC_CORPUS);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.text).toBe(SINGLE_DESIGN_Q);
    expect(drafts[0]?.sourceClaimIds).toEqual(["claim-1", "claim-2"]);
    const expectedDigests = ["syn-guideline-oxygen-002", "syn-guideline-diabetes-review-006"].map((id) =>
      labTextDigest(SYNTHETIC_CORPUS.find((entry) => entry.id === id)!.claimText),
    );
    expect(drafts[0]?.sourceSpanDigests).toEqual(expectedDigests);
  });

  it("yields nothing for a legacy digests-only board (no pack)", async () => {
    const store = new InMemoryEvidenceBoardStore();
    const stored = await modelOnlyBoard(store);
    const legacy: StoredEvidenceBoard = { board: stored.board };
    expect(deriveFollowUpQuestions(legacy, SYNTHETIC_CORPUS)).toEqual([]);
    expect(projectBoardFollowUps(legacy, SYNTHETIC_CORPUS, "clinician")).toEqual([]);
    expect(projectBoardFollowUps(legacy, SYNTHETIC_CORPUS, "patient")).toEqual([]);
  });

  it("yields nothing for a withheld brief (no claims, no board, no pack)", async () => {
    const flipping: NonNullable<LabEngineDeps["decideSnapshot"]> = (snapshot) => ({
      label: [snapshot.ageBand ?? "none", snapshot.notes.join(","), snapshot.conditions.join(",")].join("|"),
      confidence: 0.9,
      abstain: false,
    });
    const brief = await runResearchBrief(engineInput(), {
      pseudonymSecret: SECRET,
      decideSnapshot: flipping,
    });
    expect(brief.status).toBe("withheld_instability");
    expect(brief.claims).toEqual([]);
    expect(brief.gaps).toBeUndefined();
  });
});

describe("confirmFollowUpQuestions + projections", () => {
  it("clinician confirm persists verbatim; patient tier sees only confirmed, clinician sees both", async () => {
    const store = new InMemoryEvidenceBoardStore();
    const stored = await modelOnlyBoard(store);
    const drafts = deriveFollowUpQuestions(stored, SYNTHETIC_CORPUS);
    const target = drafts[0]!;

    const updated = await confirmFollowUpQuestions({
      store,
      corpus: SYNTHETIC_CORPUS,
      boardId: stored.board.boardId,
      questionIds: [target.id],
      actor: CLINICIAN,
      now: () => NOW,
    });
    expect(updated.board.followUps).toHaveLength(1);
    expect(updated.board.followUps?.[0]).toEqual(
      expect.objectContaining({
        id: target.id,
        text: target.text,
        status: "confirmed",
        confirmedAt: new Date(NOW).toISOString(),
      }),
    );
    // Clinician identity is never persisted on the record.
    expect(JSON.stringify(updated.board.followUps)).not.toContain("clinician-synthetic-1");

    const patient = projectBoardFollowUps(updated, SYNTHETIC_CORPUS, "patient");
    expect(patient.map((view) => view.text)).toEqual([ONLY_UNGRADABLE_Q1]);
    expect(patient[0]?.status).toBe("confirmed");

    const clinician = projectBoardFollowUps(updated, SYNTHETIC_CORPUS, "clinician");
    expect(clinician.map((view) => [view.text, view.status])).toEqual([
      [ONLY_UNGRADABLE_Q1, "confirmed"],
      [ONLY_UNGRADABLE_Q2, "draft"],
    ]);

    // Idempotent: confirming again keeps the original record/instant.
    const again = await confirmFollowUpQuestions({
      store,
      corpus: SYNTHETIC_CORPUS,
      boardId: stored.board.boardId,
      questionIds: [target.id],
      actor: CLINICIAN,
      now: () => NOW + 60_000,
    });
    expect(again.board.followUps).toHaveLength(1);
    expect(again.board.followUps?.[0]?.confirmedAt).toBe(new Date(NOW).toISOString());
  });

  it("refuses a patient actor with a typed refusal before any store read", async () => {
    const store = new InMemoryEvidenceBoardStore();
    const stored = await modelOnlyBoard(store);
    const drafts = deriveFollowUpQuestions(stored, SYNTHETIC_CORPUS);
    await expect(
      confirmFollowUpQuestions({
        store,
        corpus: SYNTHETIC_CORPUS,
        boardId: stored.board.boardId,
        questionIds: [drafts[0]!.id],
        actor: { clinicianId: "patient-synthetic-1", role: "patient" },
        now: () => NOW,
      }),
    ).rejects.toEqual(expect.objectContaining({ code: "actor_not_clinician" }));
    await expect(
      confirmFollowUpQuestions({
        store,
        corpus: SYNTHETIC_CORPUS,
        boardId: "board-lab-0000000000000000",
        questionIds: [drafts[0]!.id],
        actor: { clinicianId: "patient-synthetic-1", role: "patient" },
      }),
    ).rejects.toBeInstanceOf(FollowUpQuestionsError);
    const reread = (await store.get(stored.board.boardId)) as StoredEvidenceBoard;
    expect(reread.board.followUps).toBeUndefined();
  });

  it("refuses unknown boards and unknown question ids atomically (no partial write)", async () => {
    const store = new InMemoryEvidenceBoardStore();
    const stored = await modelOnlyBoard(store);
    const drafts = deriveFollowUpQuestions(stored, SYNTHETIC_CORPUS);
    await expect(
      confirmFollowUpQuestions({
        store,
        corpus: SYNTHETIC_CORPUS,
        boardId: "board-lab-0000000000000000",
        questionIds: [drafts[0]!.id],
        actor: CLINICIAN,
      }),
    ).rejects.toEqual(expect.objectContaining({ code: "board_not_found" }));

    await expect(
      confirmFollowUpQuestions({
        store,
        corpus: SYNTHETIC_CORPUS,
        boardId: stored.board.boardId,
        questionIds: [drafts[0]!.id, "fu-0000000000000000"],
        actor: CLINICIAN,
      }),
    ).rejects.toEqual(expect.objectContaining({ code: "unknown_question" }));
    const reread = (await store.get(stored.board.boardId)) as StoredEvidenceBoard;
    expect(reread.board.followUps).toBeUndefined();
  });

  it("exposes confirmed follow-ups on the board GET; legacy board GET shows none", async () => {
    const store = new InMemoryEvidenceBoardStore();
    const stored = await modelOnlyBoard(store);
    const drafts = deriveFollowUpQuestions(stored, SYNTHETIC_CORPUS);
    await confirmFollowUpQuestions({
      store,
      corpus: SYNTHETIC_CORPUS,
      boardId: stored.board.boardId,
      questionIds: [drafts[1]!.id],
      actor: CLINICIAN,
      now: () => NOW,
    });
    const app = createApp(
      { demoMode: false, jwtSecret: JWT_SECRET },
      {
        store: new MemoryCaseStore(),
        now: () => NOW,
        labEngine: { pseudonymSecret: SECRET },
        labPackKeyPair: generateSigningKeyPair(),
        labBoardStore: store,
      },
    );
    const token = signJwtForTests({
      secret: JWT_SECRET,
      organizationId: ORG,
      subjectId: "synthetic-subject",
      roles: ["clinician"],
    });
    const read = await app.request(`/v1/lab/boards/${stored.board.boardId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(read.status).toBe(200);
    const body = (await read.json()) as {
      followUps?: { text: string; status: string }[];
    };
    expect(body.followUps?.map((view) => [view.text, view.status])).toEqual([
      [ONLY_UNGRADABLE_Q1, "draft"],
      [ONLY_UNGRADABLE_Q2, "confirmed"],
    ]);

    // Legacy packless board: followUps present but empty, never invented.
    const legacyStore = new InMemoryEvidenceBoardStore();
    const legacyBoard = JSON.parse(
      JSON.stringify(stored.board),
    ) as StoredEvidenceBoard["board"] & Record<string, unknown>;
    delete legacyBoard.pack;
    delete legacyBoard.followUps;
    await legacyStore.put({ board: legacyBoard as StoredEvidenceBoard["board"] });
    const legacyApp = createApp(
      { demoMode: false, jwtSecret: JWT_SECRET },
      {
        store: new MemoryCaseStore(),
        now: () => NOW,
        labEngine: { pseudonymSecret: SECRET },
        labPackKeyPair: generateSigningKeyPair(),
        labBoardStore: legacyStore,
      },
    );
    const legacyRead = await legacyApp.request(`/v1/lab/boards/${stored.board.boardId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(legacyRead.status).toBe(200);
    const legacyBody = (await legacyRead.json()) as { followUps?: unknown[] };
    expect(legacyBody.followUps).toEqual([]);
  });
});
