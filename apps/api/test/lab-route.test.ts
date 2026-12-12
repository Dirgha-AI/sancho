import { createCaseId, createConsentId, createUuidV4, type CaseRecord, type ConsentRecord } from "@sancho/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, type AppDeps, type AppOptions } from "../src/app.js";
import {
  LAB_PSEUDONYM_SECRET_ENV,
  buildDeidentifiedSnapshot,
  ResearchBriefV1Schema,
} from "../src/lab/index.js";
import type { LabEngineDeps } from "../src/lab/index.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const LAB_SECRET = "synthetic-lab-pseudonym-secret";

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
  labDeps: Pick<AppDeps, "labEngine" | "labPseudonymSecret">,
  options: AppOptions = { demoMode: true },
): { app: ReturnType<typeof createApp>; store: MemoryCaseStore } {
  const store = new MemoryCaseStore();
  const app = createApp(options, { store, now: () => NOW, ...labDeps });
  return { app, store };
}

function postBrief(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

function snapshotSpy(): { spy: LabEngineDeps["buildSnapshot"]; calls: () => number } {
  const spy = vi.fn<NonNullable<LabEngineDeps["buildSnapshot"]>>((input, caseRef) =>
    buildDeidentifiedSnapshot(input, caseRef),
  );
  return { spy, calls: () => spy.mock.calls.length };
}

afterEach(() => {
  delete process.env[LAB_PSEUDONYM_SECRET_ENV];
});

describe("POST /v1/lab/brief", () => {
  it("releases a schema-valid synthetic brief when consent names sancho-lab", async () => {
    const { spy, calls } = snapshotSpy();
    const { app, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET, buildSnapshot: spy },
    });
    const record = makeCase();
    await store.upsert(record);

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(ResearchBriefV1Schema.safeParse(body).success).toBe(true);
    expect(body).toEqual(
      expect.objectContaining({
        status: "released",
        clinicalAuthority: false,
        retrieval: expect.objectContaining({ source: "synthetic", status: "ok" }),
      }),
    );
    expect(body.claims.length).toBeGreaterThan(0);
    for (const claim of body.claims) {
      expect(claim.citations.every((citation: string) => citation.startsWith("syn-"))).toBe(true);
    }
    expect(JSON.stringify(body)).not.toContain(record.id);
    expect(calls()).toBe(1);
    // PR3: createApp supplies an ephemeral pack pair when the Lab is configured.
    expect(body.boardId).toMatch(/^board-lab-[0-9a-f]{16}$/);
    expect(body.packDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("returns a 200 denied brief with no claims and never builds a snapshot when consent is missing", async () => {
    const { spy, calls } = snapshotSpy();
    const { app, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET, buildSnapshot: spy },
    });
    const record = makeCase({ consents: [] });
    await store.upsert(record);

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(ResearchBriefV1Schema.safeParse(body).success).toBe(true);
    expect(body).toEqual(
      expect.objectContaining({ status: "denied_consent", denialReason: "missing_consent", claims: [] }),
    );
    expect(body.retrieval).toBeUndefined();
    // PR3: a denied brief never carries pack/board wiring.
    expect(body.boardId).toBeUndefined();
    expect(body.packDigest).toBeUndefined();
    expect(calls()).toBe(0);
  });

  it("denies as provider_mismatch (still no snapshot) when consent names another provider", async () => {
    const { spy, calls } = snapshotSpy();
    const { app, store } = setup({
      labEngine: { pseudonymSecret: LAB_SECRET, buildSnapshot: spy },
    });
    const record = makeCase({ consents: [grantedConsent({ cloudProvider: "DEMO_MODE" })] });
    await store.upsert(record);

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.status).toBe("denied_consent");
    expect(body.denialReason).toBe("provider_mismatch");
    expect(body.claims).toEqual([]);
    expect(calls()).toBe(0);
  });

  it("fails closed with 500 when the Lab is configured but no pseudonym secret is supplied", async () => {
    delete process.env[LAB_PSEUDONYM_SECRET_ENV];
    const { app, store } = setup({ labEngine: {} });
    const record = makeCase();
    await store.upsert(record);

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "internal_error" }) }),
    );
  });

  it("reports provider_unconfigured when no Lab deps are supplied at all", async () => {
    const { app, store } = setup({});
    const record = makeCase();
    await store.upsert(record);

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "provider_unconfigured" }) }),
    );
  });

  it("rejects an unauthenticated request in live mode", async () => {
    const { app, store } = setup(
      { labEngine: { pseudonymSecret: LAB_SECRET } },
      { demoMode: false, jwtSecret: "synthetic-jwt-secret-0123456789abcdef" },
    );
    const record = makeCase();
    await store.upsert(record, "org-a");

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "unauthenticated" }) }),
    );
  });
});
