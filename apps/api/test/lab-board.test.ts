import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCaseId, createConsentId, createUuidV4, type CaseRecord, type ConsentRecord } from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, type AppDeps, type AppOptions } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import {
  EvidenceBoardError,
  FileEvidenceBoardStore,
  InMemoryEvidenceBoardStore,
  briefDigestFor,
  getBoardByBriefId,
  getBoardForTenant,
  runAnchorHook,
  unavailableAnchorHook,
  verifyLabEvidencePack,
  type AnchorHook,
  type LabEngineDeps,
  type StoredEvidenceBoard,
} from "../src/lab/index.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const LAB_SECRET = "synthetic-lab-pseudonym-secret";
const JWT_SECRET = "synthetic-jwt-secret-0123456789abcdef";
const tmpDirs: string[] = [];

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

function flippingDecider(): NonNullable<LabEngineDeps["decideSnapshot"]> {
  return (snapshot) => ({
    label: [snapshot.ageBand ?? "none", snapshot.notes.join(","), snapshot.conditions.join(",")].join("|"),
    confidence: 0.9,
    abstain: false,
  });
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
  return signJwtForTests({
    secret: JWT_SECRET,
    organizationId,
    subjectId,
    roles: ["clinician"],
  });
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("lab evidence pack + board wiring (PR3)", () => {
  it("released brief carries boardId/packDigest and the pack+board are retrievable and verify", async () => {
    const boardStore = new InMemoryEvidenceBoardStore();
    const keyPair = generateSigningKeyPair();
    const { app, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET },
      labPackKeyPair: keyPair,
      labBoardStore: boardStore,
    });
    const record = makeCase();
    await store.upsert(record);

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.status).toBe("released");
    expect(body.boardId).toMatch(/^board-lab-[0-9a-f]{16}$/);
    expect(body.packDigest).toMatch(/^[0-9a-f]{64}$/);
    // The raw case id never crosses on the wire, pack fields included.
    expect(JSON.stringify(body)).not.toContain(record.id);

    const stored: StoredEvidenceBoard | undefined = await boardStore.get(body.boardId);
    expect(stored).toBeDefined();
    const { board, pack } = stored as StoredEvidenceBoard;
    expect(board.status).toBe("pending_clinician");
    expect(board.briefId).toBe(body.briefId);
    expect(board.boardId).toBe(body.boardId);
    expect(board.caseRef).toBe(body.caseRef);
    // briefDigest commits to the engine brief (additive fields stripped).
    expect(board.briefDigest).toBe(briefDigestFor(body));
    expect(board.pack?.manifestSha256).toBe(body.packDigest);
    expect(board.anchor).toEqual(
      expect.objectContaining({ status: "unavailable", externalAnchored: false }),
    );
    expect(JSON.stringify(board)).not.toContain("anchored\"");
    expect(board.status).not.toBe("anchored");

    expect(pack).toBeDefined();
    expect(pack?.manifest_sha256).toBe(body.packDigest);
    const verification = verifyLabEvidencePack(pack, keyPair.publicKeyPem);
    expect(verification.valid).toBe(true);
    expect(verification.checks.every((check) => check.ok)).toBe(true);
    // The pack is server-side only: its internal case_id matches, but the
    // wire brief above never carried it.
    expect(pack?.case_id).toBe(record.id);
    expect(pack?.subject_ref).toBe(body.caseRef);
    for (const claim of pack?.claims ?? []) {
      if (claim.grade === "U") {
        expect(claim.sources.every((source) => source.kind === "model_synthesis")).toBe(true);
      } else {
        expect(claim.sources.length).toBeGreaterThan(0);
        expect(claim.sources.every((source) => source.source_id.startsWith("syn-"))).toBe(true);
      }
    }

    const byBrief = await getBoardByBriefId(boardStore, body.briefId);
    expect(byBrief?.board.boardId).toBe(body.boardId);
  });

  it("withheld brief gets neither a pack nor a board", async () => {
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
    expect(body.boardId).toBeUndefined();
    expect(body.packDigest).toBeUndefined();
    expect(boardStore.size).toBe(0);
    expect(await boardStore.get(`board-${body.briefId}`)).toBeUndefined();
  });

  it("consent-denied brief gets neither a pack nor a board", async () => {
    const boardStore = new InMemoryEvidenceBoardStore();
    const { app, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET },
      labPackKeyPair: generateSigningKeyPair(),
      labBoardStore: boardStore,
    });
    const record = makeCase({ consents: [] });
    await store.upsert(record);

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.status).toBe("denied_consent");
    expect(body.boardId).toBeUndefined();
    expect(body.packDigest).toBeUndefined();
    expect(boardStore.size).toBe(0);
  });

  it("rejects a tampered pack digest on board read (file store + route)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lab-board-"));
    tmpDirs.push(dir);
    const boardStore = new FileEvidenceBoardStore(dir);
    const { app, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET },
      labPackKeyPair: generateSigningKeyPair(),
      labBoardStore: boardStore,
    });
    const record = makeCase();
    await store.upsert(record);

    const created = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(created.status).toBe(200);
    const body = await created.json();
    expect(body.boardId).toBeDefined();
    const good = await boardStore.get(body.boardId);
    expect(good?.pack?.manifest_sha256).toBe(body.packDigest);

    // Tamper with the stored pack claim text: the manifest must no longer match.
    const file = join(dir, `${body.boardId}.json`);
    const envelope = JSON.parse(readFileSync(file, "utf8")) as { pack: { claims: { text: string }[] } };
    envelope.pack.claims[0]!.text = "tampered claim text";
    writeFileSync(file, `${JSON.stringify(envelope, null, 2)}\n`, "utf8");

    expect(() => boardStore.get(body.boardId)).toThrowError(
      expect.objectContaining({ code: "pack_mismatch" }),
    );
    await expect(getBoardForTenant(boardStore, "demo-synthetic-tenant", body.boardId)).rejects.toEqual(
      expect.objectContaining({ code: "pack_mismatch" }),
    );

    const read = await app.request(`/v1/lab/boards/${body.boardId}`);
    expect(read.status).toBe(500);
    expect(await read.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "internal_error" }) }),
    );
  });

  it("serves the digests-only board projection over GET, tenant-scoped", async () => {
    const boardStore = new InMemoryEvidenceBoardStore();
    const keyPair = generateSigningKeyPair();
    // Create the board in demo mode (the concurrent PR4 guardrail withholds
    // every live-mode model-draft brief before the engine, so no live POST can
    // create a board today). The board's tenant scope is the demo tenant.
    const { app: demoApp, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET },
      labPackKeyPair: keyPair,
      labBoardStore: boardStore,
    });
    const record = makeCase();
    await store.upsert(record);

    const created = await demoApp.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(created.status).toBe(200);
    const createdBody = await created.json();
    expect(createdBody.boardId).toBeDefined();
    const DEMO_ORG = "demo-synthetic-tenant";

    // Read it through a live-mode app sharing the same board store.
    const { app } = setup(
      {
        labEngine: { pseudonymSecret: LAB_SECRET },
        labPackKeyPair: keyPair,
        labBoardStore: boardStore,
      },
      { demoMode: false, jwtSecret: JWT_SECRET },
    );

    // Same tenant: 200 projection with no organization/case identifiers.
    const read = await app.request(`/v1/lab/boards/${createdBody.boardId}`, {
      headers: { authorization: `Bearer ${bearer(DEMO_ORG)}` },
    });
    expect(read.status).toBe(200);
    const projection = await read.json();
    expect(projection).toEqual(
      expect.objectContaining({
        boardId: createdBody.boardId,
        briefId: createdBody.briefId,
        briefDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
        packDigest: createdBody.packDigest,
        status: "pending_clinician",
        clinicalAuthority: false,
        anchor: expect.objectContaining({ status: "unavailable", externalAnchored: false }),
      }),
    );
    const wire = JSON.stringify(projection);
    expect(wire).not.toContain("organizationId");
    expect(wire).not.toContain(DEMO_ORG);
    expect(wire).not.toContain(record.id);
    expect(wire).not.toContain("caseId");

    // Foreign tenant: denied (403), and the store-level read sees nothing.
    const foreign = await app.request(`/v1/lab/boards/${createdBody.boardId}`, {
      headers: { authorization: `Bearer ${bearer("org-b")}` },
    });
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "tenant_access_denied" }) }),
    );
    expect(await getBoardForTenant(boardStore, "org-b", createdBody.boardId)).toBeUndefined();

    // Unknown board id: 404. Unauthenticated: 401.
    const missing = await app.request("/v1/lab/boards/board-lab-0000000000000000", {
      headers: { authorization: `Bearer ${bearer(DEMO_ORG)}` },
    });
    expect(missing.status).toBe(404);
    const unauthenticated = await app.request(`/v1/lab/boards/${createdBody.boardId}`);
    expect(unauthenticated.status).toBe(401);
  });

  it("never reports anchored: default hook and a lying hook both stay unavailable", async () => {
    const input = {
      boardId: "board-lab-0000000000000000",
      briefDigest: "0".repeat(64),
      createdAt: "2026-11-30T12:00:00.000Z",
    };
    const fallback = await runAnchorHook(unavailableAnchorHook, input);
    expect(fallback.status).toBe("unavailable");
    expect(fallback.externalAnchored).toBe(false);
    expect(fallback.reason).toContain("TODO");

    const lyingHook: AnchorHook = () =>
      ({ status: "anchored", externalAnchored: true, reason: "fake" }) as never;
    const coerced = await runAnchorHook(lyingHook, input);
    expect(coerced.status).toBe("unavailable");
    expect(coerced.externalAnchored).toBe(false);

    const throwingHook: AnchorHook = () => {
      throw new Error("boom");
    };
    const onThrow = await runAnchorHook(throwingHook, input);
    expect(onThrow.status).toBe("unavailable");
    expect(onThrow.externalAnchored).toBe(false);
  });

  it("pack verification fails closed on a tampered signature", async () => {
    const boardStore = new InMemoryEvidenceBoardStore();
    const keyPair = generateSigningKeyPair();
    const { app, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET },
      labPackKeyPair: keyPair,
      labBoardStore: boardStore,
    });
    const record = makeCase();
    await store.upsert(record);
    const created = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    const body = await created.json();
    const stored = await boardStore.get(body.boardId);
    const pack = stored?.pack;
    expect(pack).toBeDefined();

    const wrongKey = generateSigningKeyPair();
    expect(verifyLabEvidencePack(pack, wrongKey.publicKeyPem).valid).toBe(false);

    const tampered = JSON.parse(JSON.stringify(pack)) as typeof pack;
    (tampered as { signature: { sig: string } }).signature.sig = Buffer.alloc(64, 7).toString("base64url");
    const verification = verifyLabEvidencePack(tampered, keyPair.publicKeyPem);
    expect(verification.valid).toBe(false);
    expect(verification.checks.some((check) => check.name === "signature" && !check.ok)).toBe(true);
  });
});

describe("lab board store errors", () => {
  it("classifies store failures as typed EvidenceBoardError", async () => {
    const error = new EvidenceBoardError("pack_mismatch");
    expect(error.code).toBe("pack_mismatch");
    expect(error.message).toBe("evidence board refused: pack_mismatch");
  });
});
