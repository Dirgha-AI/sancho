import { createCaseId, createConsentId, createUuidV4, type CaseRecord, type ConsentRecord } from "@sancho/core";
import { guardAction } from "@sancho/governance";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, type AppDeps, type AppOptions } from "../src/app.js";
import {
  LAB_PSEUDONYM_SECRET_ENV,
  SYNTHETIC_CORPUS,
  buildDeidentifiedSnapshot,
  createKeywordRetriever,
  decideLabGuard,
  labGuardInputFor,
  ResearchBriefV1Schema,
} from "../src/lab/index.js";
import type { LabEngineDeps, LabRetriever, LabRetrievalQuery } from "../src/lab/index.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const LAB_SECRET = "synthetic-lab-pseudonym-secret";
const JWT_SECRET = "synthetic-jwt-secret-0123456789abcdef";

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

function engineSpies(): {
  snapshotSpy: LabEngineDeps["buildSnapshot"];
  retrieverSpy: LabRetriever;
  snapshotCalls: () => number;
  retrieverCalls: () => number;
} {
  const snapshotSpy = vi.fn<NonNullable<LabEngineDeps["buildSnapshot"]>>((input, caseRef) =>
    buildDeidentifiedSnapshot(input, caseRef),
  );
  const baseRetriever = createKeywordRetriever(SYNTHETIC_CORPUS);
  const search = vi.fn((query: LabRetrievalQuery) => baseRetriever.search(query));
  return {
    snapshotSpy,
    retrieverSpy: { search },
    snapshotCalls: () => snapshotSpy.mock.calls.length,
    retrieverCalls: () => search.mock.calls.length,
  };
}

function setup(
  spies: ReturnType<typeof engineSpies>,
  options: AppOptions = { demoMode: false, jwtSecret: JWT_SECRET },
): { app: ReturnType<typeof createApp>; store: MemoryCaseStore } {
  const store = new MemoryCaseStore();
  const labDeps: Pick<AppDeps, "labEngine" | "labPseudonymSecret"> = {
    labEngine: {
      pseudonymSecret: LAB_SECRET,
      buildSnapshot: spies.snapshotSpy,
      retriever: spies.retrieverSpy,
    },
  };
  const app = createApp(options, { store, now: () => NOW, ...labDeps });
  return { app, store };
}

function liveHeaders(): HeadersInit {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signJwtForTests({ secret: JWT_SECRET, organizationId: "org-a", roles: ["patient"] })}`,
  };
}

function postBrief(body: unknown, headers: HeadersInit = liveHeaders()): RequestInit {
  return { method: "POST", headers, body: JSON.stringify(body) };
}

afterEach(() => {
  delete process.env[LAB_PSEUDONYM_SECRET_ENV];
});

describe("decideLabGuard mapping", () => {
  it("proceeds on allow and clamp", () => {
    expect(decideLabGuard({ decision: "allow", reasons: [] })).toBe("proceed");
    expect(decideLabGuard({ decision: "clamp", reasons: ["model_draft_clamped"] })).toBe("proceed");
  });

  it("withholds on clinician_review", () => {
    expect(decideLabGuard({ decision: "clinician_review", reasons: ["model_draft_requires_clinician_review"] })).toBe(
      "withhold",
    );
  });

  it("keeps denied_consent semantics for a consent-caused refuse", () => {
    expect(decideLabGuard({ decision: "refuse", reasons: ["research_consent_missing_or_declined"] })).toBe(
      "denied_consent",
    );
  });

  it("refuses a non-consent refuse", () => {
    expect(decideLabGuard({ decision: "refuse", reasons: ["red_flag_triggered_non_emergency_refused"] })).toBe(
      "refuse",
    );
  });

  it("prefers the consent branch when a refuse carries both kinds of reason", () => {
    expect(
      decideLabGuard({
        decision: "refuse",
        reasons: ["red_flag_triggered_non_emergency_refused", "cloud_consent_missing_or_declined"],
      }),
    ).toBe("denied_consent");
  });
});

describe("labGuardInputFor derivation", () => {
  it("pins the verified input shape (model draft, machine-draft pack, null ASR)", () => {
    const input = labGuardInputFor({ record: makeCase(), researchConsent: true, cloudConsent: true });
    expect(input.action).toBe("create_research_brief");
    expect(input.source).toBe("model_draft");
    expect(input.asrConfidence).toBeNull();
    expect(input.packReview).toBe("machine_draft");
    expect(input.redFlagState).toBe("not_screened");
    expect(input.consent.research).toBe(true);
    expect(input.consent.cloud).toBe(true);
    expect(input.consent.mic).toBe(false);
    expect(input.consent.camera).toBe(false);
  });

  it("refuses on missing research consent and maps to the denied branch", () => {
    const guard = guardAction(
      labGuardInputFor({ record: makeCase(), researchConsent: false, cloudConsent: false }),
    );
    expect(guard.decision).toBe("refuse");
    expect(guard.reasons).toContain("research_consent_missing_or_declined");
    expect(decideLabGuard(guard)).toBe("denied_consent");
  });

  it("refuses a triggered case as a non-consent guardrail refuse", () => {
    const guard = guardAction(
      labGuardInputFor({
        record: makeCase({ redFlagState: "triggered" }),
        researchConsent: true,
        cloudConsent: true,
      }),
    );
    expect(guard.decision).toBe("refuse");
    expect(guard.reasons).toContain("red_flag_triggered_non_emergency_refused");
    expect(decideLabGuard(guard)).toBe("refuse");
  });

  it("lands an unscreened granted case on clinician_review (withhold)", () => {
    const guard = guardAction(
      labGuardInputFor({ record: makeCase(), researchConsent: true, cloudConsent: true }),
    );
    expect(guard.decision).toBe("clinician_review");
    expect(guard.reasons).toContain("model_draft_requires_clinician_review");
    expect(decideLabGuard(guard)).toBe("withhold");
  });
});

describe("POST /v1/lab/brief guardrail gate (live mode)", () => {
  it("withholds a clinician_review brief without running the engine (no snapshot, no retrieval)", async () => {
    const spies = engineSpies();
    const { app, store } = setup(spies);
    const record = makeCase();
    await store.upsert(record, "org-a", "synthetic-subject");

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(ResearchBriefV1Schema.safeParse(body).success).toBe(true);
    expect(body).toEqual(
      expect.objectContaining({
        status: "withheld_instability",
        clinicalAuthority: false,
        claims: [],
        twinMetrics: null,
      }),
    );
    expect(body.guard).toEqual(
      expect.objectContaining({
        decision: "clinician_review",
        reasons: expect.arrayContaining(["model_draft_requires_clinician_review"]),
      }),
    );
    expect(JSON.stringify(body)).not.toContain(record.id);
    expect(spies.snapshotCalls()).toBe(0);
    expect(spies.retrieverCalls()).toBe(0);
  });

  it("refuses a triggered case with 403 guardrail_refused and never runs the engine", async () => {
    const spies = engineSpies();
    const { app, store } = setup(spies);
    const record = makeCase({ redFlagState: "triggered" });
    await store.upsert(record, "org-a", "synthetic-subject");

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body.error.code).toBe("guardrail_refused");
    expect(body.error.fields).toContain("red_flag_triggered_non_emergency_refused");
    expect(JSON.stringify(body)).not.toContain(record.id);
    expect(spies.snapshotCalls()).toBe(0);
    expect(spies.retrieverCalls()).toBe(0);
  });

  it("preserves the PR2 denied brief (200, no snapshot) when consent is missing", async () => {
    const spies = engineSpies();
    const { app, store } = setup(spies);
    const record = makeCase({ consents: [] });
    await store.upsert(record, "org-a", "synthetic-subject");

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(ResearchBriefV1Schema.safeParse(body).success).toBe(true);
    expect(body).toEqual(
      expect.objectContaining({ status: "denied_consent", denialReason: "missing_consent", claims: [] }),
    );
    expect(body.guard).toBeUndefined();
    expect(spies.snapshotCalls()).toBe(0);
    expect(spies.retrieverCalls()).toBe(0);
  });

  it("preserves the PR2 denied brief on provider mismatch (consent verdict stays engine-owned)", async () => {
    const spies = engineSpies();
    const { app, store } = setup(spies);
    const record = makeCase({ consents: [grantedConsent({ cloudProvider: "DEMO_MODE" })] });
    await store.upsert(record, "org-a", "synthetic-subject");

    const response = await app.request("/v1/lab/brief", postBrief({ caseId: record.id }));
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body).toEqual(
      expect.objectContaining({ status: "denied_consent", denialReason: "provider_mismatch", claims: [] }),
    );
    expect(spies.snapshotCalls()).toBe(0);
    expect(spies.retrieverCalls()).toBe(0);
  });
});

describe("POST /v1/lab/brief guardrail gate (demo mode unchanged)", () => {
  it("skips the guard entirely in demo mode: a triggered case still releases as before", async () => {
    const spies = engineSpies();
    const { app, store } = setup(spies, { demoMode: true });
    const record = makeCase({ redFlagState: "triggered" });
    await store.upsert(record);

    const response = await app.request(
      "/v1/lab/brief",
      postBrief({ caseId: record.id }, { "content-type": "application/json" }),
    );
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.status).toBe("released");
    expect(body.guard).toBeUndefined();
    expect(spies.snapshotCalls()).toBe(1);
    expect(spies.retrieverCalls()).toBeGreaterThan(0);
  });
});
