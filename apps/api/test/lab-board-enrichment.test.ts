import { createHash } from "node:crypto";
import { createCaseId, createConsentId, createUuidV4, type CaseRecord, type ConsentRecord } from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { describe, expect, it } from "vitest";
import { createApp, type AppDeps, type AppOptions } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import {
  InMemoryEvidenceBoardStore,
  ResearchBriefV1Schema,
  enrichStoredBoard,
  labTextDigest,
  runResearchBrief,
  type LabEngineDeps,
  type StoredEvidenceBoard,
} from "../src/lab/index.js";
import { SYNTHETIC_CORPUS } from "../src/lab/corpus.js";
import type { ConsentEdgeV2 } from "@sancho/core";
import type { ResearchBriefInput } from "../src/lab/service.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const LAB_SECRET = "synthetic-lab-pseudonym-secret";
const JWT_SECRET = "synthetic-jwt-secret-0123456789abcdef";
const CASE_ID = "3f6d9a2e-7b1c-4e8a-9c2d-5a4b3c2d1e0f";
const CONSENT_ID = "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SUBJECT_ID = "subject-synthetic-zara-001";
const PROVIDER = "sancho-lab";
const AT = "2026-11-25T10:00:00.000Z";
const DEMO_ORG = "demo-synthetic-tenant";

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

function grantedConsent(overrides: Partial<ConsentRecord> = {}): ConsentRecord {
  return {
    id: createConsentId(),
    kind: "cloud_processing",
    granted: true,
    recordedAtISO: "2026-11-18T10:00:00.000Z",
    language: "en",
    cloudProvider: "sancho-lab",
    ...overrides,
  };
}

function makeCase(overrides: Partial<CaseRecord> = {}): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: "2026-11-18T10:00:00.000Z",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [
      {
        id: createUuidV4(),
        key: "symptom",
        value: "persistent breathlessness with a normal chest radiograph",
        source: "clinician",
        confirmed: true,
        language: "en",
        reviewStatus: "confirmed",
      },
    ],
    consents: [grantedConsent()],
    answers: [],
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
    ...overrides,
  };
}

function setup(
  labDeps: Pick<AppDeps, "labEngine" | "labPseudonymSecret" | "labPackKeyPair" | "labBoardStore">,
  options: AppOptions = { demoMode: true },
): { app: ReturnType<typeof createApp>; store: MemoryCaseStore } {
  const store = new MemoryCaseStore();
  const app = createApp(options, { store, now: () => NOW, ...labDeps });
  return { app, store };
}

function postBrief(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

function bearer(organizationId: string, subjectId = "synthetic-subject"): string {
  return signJwtForTests({ secret: JWT_SECRET, organizationId, subjectId, roles: ["clinician"] });
}

function flippingDecider(): NonNullable<LabEngineDeps["decideSnapshot"]> {
  return (snapshot) => ({
    label: [snapshot.ageBand ?? "none", snapshot.notes.join(","), snapshot.conditions.join(",")].join("|"),
    confidence: 0.9,
    abstain: false,
  });
}

describe("board enrichment at the claim-evaluation write path (service)", () => {
  it("captures spans, stance, and grade reasons for citable claims", async () => {
    const brief = await runResearchBrief(engineInput(), { pseudonymSecret: LAB_SECRET });
    expect(brief.status).toBe("released");
    expect(ResearchBriefV1Schema.safeParse(brief).success).toBe(true);

    const citable = brief.claims.filter((claim) => claim.grade !== "model_synthesis");
    expect(citable.length).toBeGreaterThan(0);
    for (const claim of citable) {
      expect(claim.spans).toBeDefined();
      expect(claim.spans?.length).toBe(claim.citations.length);
      for (const span of claim.spans ?? []) {
        const entry = SYNTHETIC_CORPUS.find((candidate) => candidate.id === span.sourceId);
        expect(entry).toBeDefined();
        expect(span.text).toBe(entry?.claimText);
        expect(span.start).toBe(0);
        expect(span.end).toBe(entry?.claimText.length);
        expect(span.textDigest).toBe(labTextDigest(span.text));
        expect(span.textDigest).toBe(createHash("sha256").update(span.text, "utf8").digest("hex"));
        expect(span.level).toBe("synthetic");
      }
      expect(claim.stance?.includedTotal).toBe(claim.citations.length);
      expect(claim.stance?.supports).toHaveLength(claim.citations.length);
      expect(claim.stance?.contradicts).toEqual([]);
      expect(claim.stance?.supports[0]?.population).toBeNull();
      expect(claim.stance?.supports[0]?.sampleSize).toBeNull();
      expect(claim.gradeReasons?.certainty).toContain("not reported");
      expect(claim.gradeReasons?.quality).toContain("Strongest cited synthetic entry");
    }
    // Gaps/questions are additive arrays on a released brief (possibly empty).
    expect(Array.isArray(brief.gaps)).toBe(true);
    expect(Array.isArray(brief.clinicianQuestions)).toBe(true);
    for (const gap of brief.gaps ?? []) {
      expect(gap.clinicianQuestions.length).toBeGreaterThan(0);
      expect(brief.clinicianQuestions).toContain(gap.clinicianQuestions[0]);
    }
  });

  it("returns empty spans (never fabricated) and the U floor for model-synthesis claims", async () => {
    const brief = await runResearchBrief(
      engineInput({
        draftClaims: [
          { text: "A drafted line with no citable source behind it." },
          {
            text: "A drafted line backed by the synthetic oxygen guideline.",
            citations: ["syn-guideline-oxygen-002"],
          },
        ],
      }),
      { pseudonymSecret: LAB_SECRET },
    );
    expect(brief.status).toBe("released");
    const model = brief.claims.find((claim) => claim.grade === "model_synthesis");
    expect(model).toBeDefined();
    expect(model?.spans).toEqual([]);
    expect(model?.stance).toEqual({ supports: [], contradicts: [], mentions: [], includedTotal: 0 });
    expect(model?.gradeReasons?.adjustments.join(" ")).toContain("model_synthesis floor");
    expect(model?.gradeReasons?.quality).toContain("No citable source");

    const backed = brief.claims.find((claim) => claim.citations.includes("syn-guideline-oxygen-002"));
    expect(backed?.spans?.[0]?.sourceId).toBe("syn-guideline-oxygen-002");
    expect(backed?.stance?.supports[0]?.design).toBe("guideline");
  });

  it("derives the only_ungradable gap when no claim is citable", async () => {
    const brief = await runResearchBrief(
      engineInput({
        draftClaims: [{ text: "Only a drafted line, with nothing citable." }],
        // Empty retrieval + no draft citations: every claim is model synthesis.
        question: "zzzznomatchterm",
      }),
      { pseudonymSecret: LAB_SECRET, retriever: { search: () => [] } },
    );
    expect(brief.status).toBe("released");
    expect(brief.claims.every((claim) => claim.grade === "model_synthesis")).toBe(true);
    const gap = brief.gaps?.find((candidate) => candidate.kind === "only_ungradable");
    expect(gap).toBeDefined();
    expect(gap?.clinicianQuestions.join(" ")).toContain("needs_clinician");
    expect(brief.clinicianQuestions).toContain(gap?.clinicianQuestions[0]);
    // Retrieval was empty, so thin_retrieval fires too.
    expect(brief.gaps?.some((candidate) => candidate.kind === "thin_retrieval")).toBe(true);
  });
});

describe("board enrichment over HTTP (POST brief + GET board)", () => {
  it("returns spans on the brief and on the enriched board read, digests intact", async () => {
    const boardStore = new InMemoryEvidenceBoardStore();
    const keyPair = generateSigningKeyPair();
    const { app: demoApp, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET },
      labPackKeyPair: keyPair,
      labBoardStore: boardStore,
    });
    const record = makeCase();
    await store.upsert(record);

    const created = await demoApp.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(created.status).toBe(200);
    const body = await created.json();
    expect(body.status).toBe("released");
    expect(body.boardId).toMatch(/^board-lab-[0-9a-f]{16}$/);
    const briefSpanClaim = body.claims.find((claim: { spans?: unknown[] }) => (claim.spans?.length ?? 0) > 0);
    expect(briefSpanClaim).toBeDefined();
    expect(briefSpanClaim.spans[0].textDigest).toBe(labTextDigest(briefSpanClaim.spans[0].text));

    const { app } = setup(
      { labEngine: { pseudonymSecret: LAB_SECRET }, labPackKeyPair: keyPair, labBoardStore: boardStore },
      { demoMode: false, jwtSecret: JWT_SECRET },
    );
    const read = await app.request(`/v1/lab/boards/${body.boardId}`, {
      headers: { authorization: `Bearer ${bearer(DEMO_ORG)}` },
    });
    expect(read.status).toBe(200);
    const projection = await read.json();
    // Back-compat digests-only base is unchanged.
    expect(projection).toEqual(
      expect.objectContaining({
        boardId: body.boardId,
        briefId: body.briefId,
        briefDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
        packDigest: body.packDigest,
        status: "pending_clinician",
        clinicalAuthority: false,
      }),
    );
    expect(Array.isArray(projection.claims)).toBe(true);
    expect(projection.claims.map((claim: { id: string }) => claim.id)).toEqual(
      body.claims.map((claim: { id: string }) => claim.id),
    );
    const enrichedSpanClaim = projection.claims.find(
      (claim: { spans?: unknown[] }) => (claim.spans?.length ?? 0) > 0,
    );
    expect(enrichedSpanClaim).toBeDefined();
    expect(enrichedSpanClaim.spans[0].text).toBe(briefSpanClaim.spans[0].text);
    expect(enrichedSpanClaim.spans[0].textDigest).toBe(briefSpanClaim.spans[0].textDigest);
    expect(enrichedSpanClaim.stance.supports.length).toBe(enrichedSpanClaim.citations.length);
    expect(enrichedSpanClaim.gradeReasons.quality).toContain("Strongest cited synthetic entry");
    expect(Array.isArray(projection.gaps)).toBe(true);
    expect(Array.isArray(projection.clinicianQuestions)).toBe(true);
    expect(projection.spanIntegrityFailures).toBe(0);
    const wire = JSON.stringify(projection);
    expect(wire).not.toContain(record.id);
    expect(wire).not.toContain("organizationId");
  });

  it("withheld brief: zero claims, no enrichment fields, and no board to read (404)", async () => {
    const boardStore = new InMemoryEvidenceBoardStore();
    const { app, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET, decideSnapshot: flippingDecider() },
      labPackKeyPair: generateSigningKeyPair(),
      labBoardStore: boardStore,
    });
    const record = makeCase();
    await store.upsert(record);

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.status).toBe("withheld_instability");
    expect(body.claims).toEqual([]);
    expect(body.gaps).toBeUndefined();
    expect(body.clinicianQuestions).toBeUndefined();
    expect(body.boardId).toBeUndefined();
    expect(boardStore.size).toBe(0);

    const read = await app.request(`/v1/lab/boards/board-${body.briefId}`);
    expect(read.status).toBe(404);
    const text = await read.text();
    expect(text).not.toContain("claim");
  });

  it("cross-tenant board read is denied and unknown board is 404", async () => {
    const boardStore = new InMemoryEvidenceBoardStore();
    const keyPair = generateSigningKeyPair();
    const { app: demoApp, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET },
      labPackKeyPair: keyPair,
      labBoardStore: boardStore,
    });
    const record = makeCase();
    await store.upsert(record);
    const created = await demoApp.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    const body = await created.json();
    expect(body.boardId).toBeDefined();

    const { app } = setup(
      { labEngine: { pseudonymSecret: LAB_SECRET }, labPackKeyPair: keyPair, labBoardStore: boardStore },
      { demoMode: false, jwtSecret: JWT_SECRET },
    );
    // Established tenant pattern (cases + existing lab-board test): foreign
    // tenant is 403 tenant_access_denied, never the board; unknown id is 404.
    const foreign = await app.request(`/v1/lab/boards/${body.boardId}`, {
      headers: { authorization: `Bearer ${bearer("org-enrichment-foreign")}` },
    });
    expect(foreign.status).toBe(403);
    const foreignBody = await foreign.json();
    expect(JSON.stringify(foreignBody)).not.toContain("spans");

    const missing = await app.request("/v1/lab/boards/board-lab-0000000000000000", {
      headers: { authorization: `Bearer ${bearer(DEMO_ORG)}` },
    });
    expect(missing.status).toBe(404);
  });
});

describe("enrichStoredBoard projector fail-closed behaviour", () => {
  it("drops spans whose digest no longer matches the corpus text (counted, claims kept)", async () => {
    const boardStore = new InMemoryEvidenceBoardStore();
    const { app, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET },
      labPackKeyPair: generateSigningKeyPair(),
      labBoardStore: boardStore,
    });
    const record = makeCase();
    await store.upsert(record);
    const created = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    const body = await created.json();
    const stored = (await boardStore.get(body.boardId)) as StoredEvidenceBoard;
    expect(stored.pack).toBeDefined();

    const good = enrichStoredBoard(stored, SYNTHETIC_CORPUS);
    expect(good.claims.some((claim) => claim.spans.length > 0)).toBe(true);
    expect(good.spanIntegrityFailures).toBe(0);

    const spanSourceId = good.claims
      .flatMap((claim) => claim.spans)
      .find((span) => span !== undefined)?.sourceId as string;
    const tamperedCorpus = SYNTHETIC_CORPUS.map((entry) =>
      entry.id === spanSourceId ? { ...entry, claimText: `${entry.claimText} tampered` } : entry,
    );
    const tampered = enrichStoredBoard(stored, tamperedCorpus);
    expect(tampered.spanIntegrityFailures).toBeGreaterThan(0);
    expect(
      tampered.claims.flatMap((claim) => claim.spans).every((span) => span.sourceId !== spanSourceId),
    ).toBe(true);
    // Claims themselves are kept (from the signed pack); only bad spans drop.
    expect(tampered.claims.map((claim) => claim.id)).toEqual(good.claims.map((claim) => claim.id));
  });

  it("yields empty claims for a board with no pack (never invented)", async () => {
    const boardStore = new InMemoryEvidenceBoardStore();
    const { app, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET },
      labPackKeyPair: generateSigningKeyPair(),
      labBoardStore: boardStore,
    });
    const record = makeCase();
    await store.upsert(record);
    const created = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    const body = await created.json();
    const stored = (await boardStore.get(body.boardId)) as StoredEvidenceBoard;
    const enriched = enrichStoredBoard({ board: stored.board }, SYNTHETIC_CORPUS);
    expect(enriched.claims).toEqual([]);
    expect(enriched.gaps).toEqual([]);
    expect(enriched.clinicianQuestions).toEqual([]);
    expect(enriched.spanIntegrityFailures).toBe(0);
  });
});
