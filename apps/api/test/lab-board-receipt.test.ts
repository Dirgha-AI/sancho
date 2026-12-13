import { createHash } from "node:crypto";
import { createCaseId, createConsentId, createUuidV4, scanForPhi, type CaseRecord, type ConsentRecord } from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { describe, expect, it } from "vitest";
import { createApp, type AppDeps, type AppOptions } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import {
  BoardReceiptError,
  InMemoryEvidenceBoardStore,
  boardReceiptKeyLabel,
  issueBoardReceipt,
  verifyBoardReceipt,
  type LabEngineDeps,
  type StoredEvidenceBoard,
} from "../src/lab/index.js";
import { SYNTHETIC_CORPUS } from "../src/lab/corpus.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const LAB_SECRET = "synthetic-lab-pseudonym-secret";
const JWT_SECRET = "synthetic-jwt-secret-0123456789abcdef";
const DEMO_ORG = "demo-synthetic-tenant";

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

async function releasedBoard(keyPairOverride?: ReturnType<typeof generateSigningKeyPair>): Promise<{
  boardStore: InMemoryEvidenceBoardStore;
  stored: StoredEvidenceBoard;
  body: Record<string, unknown>;
  keyPair: ReturnType<typeof generateSigningKeyPair>;
  recordId: string;
}> {
  const keyPair = keyPairOverride ?? generateSigningKeyPair();
  const boardStore = new InMemoryEvidenceBoardStore();
  const { app, store } = setup({
    labEngine: { pseudonymSecret: LAB_SECRET },
    labPackKeyPair: keyPair,
    labBoardStore: boardStore,
  });
  const record = makeCase();
  await store.upsert(record);
  const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
  expect(response.status).toBe(200);
  const body = (await response.json()) as Record<string, unknown>;
  const stored = (await boardStore.get(body.boardId as string)) as StoredEvidenceBoard;
  return { boardStore, stored, body, keyPair, recordId: record.id };
}

function cloneStored(stored: StoredEvidenceBoard): StoredEvidenceBoard {
  return JSON.parse(JSON.stringify(stored)) as StoredEvidenceBoard;
}

describe("PR5 signed board receipt (issuance)", () => {
  it("issues a receipt on the brief and board read, labelled pinned, and verifies", async () => {
    const { stored, body, keyPair, recordId } = await releasedBoard();
    const briefBody = body as unknown as {
      boardId: string;
      packDigest: string;
      receipt: {
        payload: Record<string, unknown> & { boardId: string; organizationDigest: string };
        signature: string;
        keyLabel: string;
        publicKey: string;
      };
    };
    expect(briefBody.receipt).toBeDefined();
    expect(briefBody.receipt.payload.boardId).toBe(briefBody.boardId);
    expect(briefBody.receipt.payload.organizationDigest).toBe(
      createHash("sha256").update(DEMO_ORG, "utf8").digest("hex"),
    );
    expect(JSON.stringify(briefBody.receipt.payload)).not.toContain(DEMO_ORG);
    expect(briefBody.receipt.keyLabel).toMatch(/^pinned:[0-9a-f]{16}$/);
    expect(briefBody.receipt.publicKey).toBe(keyPair.publicKeyPem);
    expect(Buffer.from(briefBody.receipt.signature, "base64url").length).toBe(64);
    // Not the raw case id anywhere on the receipt wire.
    expect(JSON.stringify(briefBody.receipt)).not.toContain(recordId);

    expect(stored.board.receipt).toBeDefined();
    expect(stored.board.receipt?.keyLabel).toBe(briefBody.receipt.keyLabel);
    const verification = verifyBoardReceipt(stored, SYNTHETIC_CORPUS);
    expect(verification).toEqual(
      expect.objectContaining({ state: "verified", keyLabel: briefBody.receipt.keyLabel }),
    );
    expect(verifyBoardReceipt(stored, SYNTHETIC_CORPUS, keyPair.publicKeyPem).state).toBe("verified");
  });

  it("labels an app-generated (ephemeral) signing pair as ephemeral", async () => {
    const boardStore = new InMemoryEvidenceBoardStore();
    const { app, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET },
      labBoardStore: boardStore,
    });
    const record = makeCase();
    await store.upsert(record);
    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { receipt?: { keyLabel: string } };
    expect(body.receipt?.keyLabel).toMatch(/^ephemeral:[0-9a-f]{16}$/);
  });

  it("does not phi-refuse a board whose key fingerprint contains a phone-shaped digit run", async () => {
    // Regression: assertNoPhi scanned receipt.keyLabel (`pinned:<16hex>`);
    // ~5% of random fingerprints contain a 10-digit run that trips the phone
    // detector, failing board creation with a generic 500. Generate key
    // pairs until one's label is phone-shaped, then the board must issue.
    let digitHeavyKeyPair: ReturnType<typeof generateSigningKeyPair> | undefined;
    for (let attempt = 0; attempt < 1000 && digitHeavyKeyPair === undefined; attempt += 1) {
      const candidate = generateSigningKeyPair();
      if (!scanForPhi(boardReceiptKeyLabel(candidate.publicKeyPem, "pinned")).clean) digitHeavyKeyPair = candidate;
    }
    expect(digitHeavyKeyPair).toBeDefined();
    const { body, stored } = await releasedBoard(digitHeavyKeyPair);
    expect(body.boardId).toBeDefined();
    expect(stored.board.receipt?.keyLabel).toBe(boardReceiptKeyLabel(digitHeavyKeyPair!.publicKeyPem, "pinned"));
  });

  it("exposes the same receipt on the tenant-scoped board read", async () => {
    const { boardStore, stored, body, keyPair } = await releasedBoard();
    const { app } = setup(
      {
        labEngine: { pseudonymSecret: LAB_SECRET },
        labPackKeyPair: keyPair,
        labBoardStore: boardStore,
      },
      { demoMode: false, jwtSecret: JWT_SECRET },
    );
    const read = await app.request(`/v1/lab/boards/${stored.board.boardId}`, {
      headers: { authorization: `Bearer ${bearer(DEMO_ORG)}` },
    });
    expect(read.status).toBe(200);
    const projection = (await read.json()) as {
      receipt?: { payload: unknown; signature: string; keyLabel: string };
      briefDigest: string;
    };
    expect(projection.receipt).toBeDefined();
    expect(projection.receipt?.signature).toBe(
      (body as unknown as { receipt: { signature: string } }).receipt.signature,
    );
    expect(projection.receipt?.payload).toEqual(
      (body as unknown as { receipt: { payload: unknown } }).receipt.payload,
    );
    expect(JSON.stringify(projection)).not.toContain(DEMO_ORG);
  });

  it("fails issuance closed on a malformed signing key", async () => {
    const { stored } = await releasedBoard();
    const goodPair = generateSigningKeyPair();
    expect(() =>
      issueBoardReceipt({
        boardId: stored.board.boardId,
        briefId: stored.board.briefId,
        briefDigest: stored.board.briefDigest,
        organizationId: stored.board.organizationId,
        releasedAt: stored.board.createdAt,
        requesterRole: "clinician",
        pack: stored.pack as never,
        corpus: SYNTHETIC_CORPUS,
        keyPair: { publicKeyPem: goodPair.publicKeyPem, privateKeyPem: "not a pem" },
        issuedAt: stored.board.createdAt,
      }),
    ).toThrowError(expect.objectContaining({ code: "receipt_signing_failed" }));
    expect(() => {
      throw new BoardReceiptError("receipt_signing_failed");
    }).toThrowError(BoardReceiptError);
  });
});

describe("PR5 verifyBoardReceipt tamper behaviour", () => {
  it("fails when any signed pack field is modified", async () => {
    const { stored } = await releasedBoard();
    expect(verifyBoardReceipt(stored, SYNTHETIC_CORPUS).state).toBe("verified");

    const textTampered = cloneStored(stored);
    textTampered.pack!.claims[0]!.text = "tampered claim text";
    expect(verifyBoardReceipt(textTampered, SYNTHETIC_CORPUS)).toEqual({
      state: "invalid",
      reason: "payload_mismatch",
    });

    const gradeTampered = cloneStored(stored);
    const citable = gradeTampered.pack!.claims.find((claim) => claim.grade !== "U")!;
    citable.grade = citable.grade === "A" ? "C" : "A";
    expect(verifyBoardReceipt(gradeTampered, SYNTHETIC_CORPUS).state).toBe("invalid");

    const counterTampered = cloneStored(stored);
    counterTampered.pack!.claims[0]!.counterexamples = ["tampered counterexample"];
    expect(verifyBoardReceipt(counterTampered, SYNTHETIC_CORPUS).state).toBe("invalid");
  });

  it("fails when the stored payload itself is modified", async () => {
    const { stored } = await releasedBoard();

    const gapTampered = cloneStored(stored);
    const payload = gapTampered.board.receipt!.payload as unknown as {
      gaps: { title: string }[];
      claims: { spans: { textDigest: string }[] }[];
    };
    if (payload.gaps.length > 0) payload.gaps[0]!.title = "tampered gap";
    else payload.claims[0]!.spans[0]!.textDigest = "0".repeat(64);
    expect(verifyBoardReceipt(gapTampered, SYNTHETIC_CORPUS)).toEqual({
      state: "invalid",
      reason: "payload_mismatch",
    });

    const roleTampered = cloneStored(stored);
    (roleTampered.board.receipt!.payload as { requesterRole: string }).requesterRole = "support_readonly";
    expect(verifyBoardReceipt(roleTampered, SYNTHETIC_CORPUS).state).toBe("invalid");
  });

  it("fails on a forged signature and on the wrong key", async () => {
    const { stored, keyPair } = await releasedBoard();

    const forged = cloneStored(stored);
    forged.board.receipt!.signature = Buffer.alloc(64, 7).toString("base64url");
    expect(verifyBoardReceipt(forged, SYNTHETIC_CORPUS)).toEqual({
      state: "invalid",
      reason: "signature_invalid",
    });

    const otherPair = generateSigningKeyPair();
    expect(verifyBoardReceipt(stored, SYNTHETIC_CORPUS, otherPair.publicKeyPem)).toEqual({
      state: "invalid",
      reason: "key_mismatch",
    });

    const swappedKey = cloneStored(stored);
    swappedKey.board.receipt!.publicKeyPem = otherPair.publicKeyPem;
    expect(verifyBoardReceipt(swappedKey, SYNTHETIC_CORPUS).state).toBe("invalid");
    // Sanity: the genuine key still verifies the untouched board.
    expect(verifyBoardReceipt(stored, SYNTHETIC_CORPUS, keyPair.publicKeyPem).state).toBe("verified");
  });
});

describe("PR5 withheld and legacy boards carry no receipt", () => {
  it("withheld brief: zero claims, zero receipt, no board", async () => {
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
    const body = (await response.json()) as { status: string; claims: unknown[]; receipt?: unknown };
    expect(body.status).toBe("withheld_instability");
    expect(body.claims).toEqual([]);
    expect(body.receipt).toBeUndefined();
    expect(boardStore.size).toBe(0);
  });

  it("legacy board (receipt stripped): verify returns unreceipted, GET omits receipt", async () => {
    const { boardStore, stored, keyPair } = await releasedBoard();
    const legacy = cloneStored(stored);
    delete (legacy.board as { receipt?: unknown }).receipt;
    expect(verifyBoardReceipt(legacy, SYNTHETIC_CORPUS)).toEqual({ state: "unreceipted" });
    expect(verifyBoardReceipt(legacy, SYNTHETIC_CORPUS, keyPair.publicKeyPem)).toEqual({
      state: "unreceipted",
    });

    const legacyStore = new InMemoryEvidenceBoardStore();
    await legacyStore.put(legacy);
    const { app } = setup(
      { labEngine: { pseudonymSecret: LAB_SECRET }, labPackKeyPair: keyPair, labBoardStore: legacyStore },
      { demoMode: false, jwtSecret: JWT_SECRET },
    );
    const read = await app.request(`/v1/lab/boards/${legacy.board.boardId}`, {
      headers: { authorization: `Bearer ${bearer(DEMO_ORG)}` },
    });
    expect(read.status).toBe(200);
    const projection = (await read.json()) as Record<string, unknown>;
    expect(projection.receipt).toBeUndefined();
    // Digests-only base still served for the legacy board.
    expect(projection.briefDigest).toBe(stored.board.briefDigest);
    expect(boardStore.size).toBeGreaterThan(0);
  });
});
