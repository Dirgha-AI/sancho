import { withdraw, type ConsentEdgeV2 } from "@sancho/core";
import { describe, expect, it, vi } from "vitest";
import {
  LAB_DISCLAIMER,
  ResearchBriefV1Schema,
  buildDeidentifiedSnapshot,
  createLabEngine,
  runResearchBrief,
} from "../src/lab/service.js";
import type {
  LabCaseInput,
  LabEngineDeps,
  ResearchBriefInput,
} from "../src/lab/service.js";
import { SYNTHETIC_CORPUS } from "../src/lab/corpus.js";

// Every value here is synthetic. No real patient data is used.
const CASE_ID = "3f6d9a2e-7b1c-4e8a-9c2d-5a4b3c2d1e0f";
const CONSENT_ID = "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SUBJECT_ID = "subject-synthetic-zara-001";
const PROVIDER = "sancho-lab";
const AT = "2026-11-25T10:00:00.000Z";
const SECRET = "synthetic-lab-pseudonym-secret";
const PATIENT_NAME = "Zara Syntheticpatient";
const PHONE = "+91-90000-11111";
const EMAIL = "zara.synthetic@example.test";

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

function input(overrides: Partial<ResearchBriefInput> = {}): ResearchBriefInput {
  return {
    caseRecord: {
      id: CASE_ID,
      patientName: PATIENT_NAME,
      contactPhone: PHONE,
      email: EMAIL,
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

function deps(overrides: Partial<LabEngineDeps> = {}): LabEngineDeps {
  return { pseudonymSecret: SECRET, ...overrides };
}

function expectCeiling(brief: Awaited<ReturnType<typeof runResearchBrief>>): void {
  expect(brief.clinicalAuthority).toBe(false);
  expect(brief.disclaimer).toBe(LAB_DISCLAIMER);
  expect(brief.disclaimer).toBe(
    "Research synthesis — non-diagnostic, requires clinician verification",
  );
}

/** Snapshot-builder spy: wraps the real builder so a released run still works. */
function snapshotSpy() {
  return vi.fn(
    (briefInput: ResearchBriefInput, caseRef: string) =>
      buildDeidentifiedSnapshot(briefInput, caseRef),
  );
}

describe("lab engine consent gate (consent before snapshot)", () => {
  it("denies when no consent edge is presented, without building a snapshot", async () => {
    const buildSnapshot = snapshotSpy();
    const brief = await runResearchBrief(
      input({ consentEdge: undefined }),
      deps({ buildSnapshot }),
    );
    expect(brief.status).toBe("denied_consent");
    expect(brief.denialReason).toBe("missing_consent");
    expect(brief.claims).toEqual([]);
    expect(brief.twinMetrics).toBeNull();
    expect(brief.retrieval).toBeUndefined();
    expect(buildSnapshot).not.toHaveBeenCalled();
    expectCeiling(brief);
    expect(() => ResearchBriefV1Schema.parse(brief)).not.toThrow();
  });

  it("denies a withdrawn consent with the core gate reason, without building a snapshot", async () => {
    const buildSnapshot = snapshotSpy();
    const withdrawn = withdraw(consentEdge(), "2026-11-20T10:00:00.000Z");
    const brief = await runResearchBrief(
      input({ consentEdge: withdrawn }),
      deps({ buildSnapshot }),
    );
    expect(brief.status).toBe("denied_consent");
    expect(brief.denialReason).toBe("withdrawn");
    expect(brief.claims).toEqual([]);
    expect(buildSnapshot).not.toHaveBeenCalled();
    expectCeiling(brief);
  });

  it("denies on subject mismatch, without building a snapshot", async () => {
    const buildSnapshot = snapshotSpy();
    const brief = await runResearchBrief(
      input({ subjectId: "subject-synthetic-other-002" }),
      deps({ buildSnapshot }),
    );
    expect(brief.status).toBe("denied_consent");
    expect(brief.denialReason).toBe("subject_mismatch");
    expect(brief.claims).toEqual([]);
    expect(buildSnapshot).not.toHaveBeenCalled();
    expectCeiling(brief);
  });

  it("denies when the consent scope is not research_personal", async () => {
    const brief = await runResearchBrief(
      input({ consentEdge: consentEdge({ scope: ["something_else"] }) }),
      deps(),
    );
    expect(brief.status).toBe("denied_consent");
    expect(brief.denialReason).toBe("scope_missing");
    expectCeiling(brief);
  });

  it("denies when the consent names a different provider", async () => {
    const brief = await runResearchBrief(
      input({ consentEdge: consentEdge({ granted_to_provider: "another-provider" }) }),
      deps(),
    );
    expect(brief.status).toBe("denied_consent");
    expect(brief.denialReason).toBe("provider_mismatch");
    expectCeiling(brief);
  });

  it("never reads case data when consent is denied (privacy order regression)", async () => {
    // Probe: every case field the snapshot builder consumes is a getter that
    // records the read. The gate itself legitimately reads caseRecord.id to bind
    // the consent; every other field must stay untouched on a denial.
    const touched: string[] = [];
    const caseRecord: LabCaseInput = {
      id: CASE_ID,
      get patientName(): string {
        touched.push("patientName");
        return PATIENT_NAME;
      },
      get contactPhone(): string {
        touched.push("contactPhone");
        return PHONE;
      },
      get email(): string {
        touched.push("email");
        return EMAIL;
      },
      get ageYears(): number {
        touched.push("ageYears");
        return 45;
      },
      get conditions(): readonly string[] {
        touched.push("conditions");
        return ["persistent breathlessness"];
      },
      get medications(): readonly string[] {
        touched.push("medications");
        return ["synthetic medication review due"];
      },
      get labs() {
        touched.push("labs");
        return [{ name: "chest radiograph", value: "normal" }];
      },
      get facts() {
        touched.push("facts");
        return [];
      },
      get notes() {
        touched.push("notes");
        return ["Patient reports breathlessness walking to the kitchen."];
      },
    };

    const denials: ResearchBriefInput[] = [
      input({ caseRecord, consentEdge: undefined }),
      input({ caseRecord, subjectId: "subject-synthetic-other-002" }),
      input({ caseRecord, consentEdge: withdraw(consentEdge(), "2026-11-20T10:00:00.000Z") }),
    ];
    for (const deniedInput of denials) {
      touched.length = 0;
      const brief = await runResearchBrief(deniedInput, deps());
      expect(brief.status).toBe("denied_consent");
      expect(brief.claims).toEqual([]);
      expect(touched).toEqual([]);
      // A denied brief carries no snapshot-derived fields at all.
      expect(Object.keys(brief).sort()).toEqual(
        ["briefId", "caseRef", "claims", "clinicalAuthority", "denialReason", "disclaimer", "status", "twinMetrics"].sort(),
      );
    }
  });

  it("derives a denied brief id from non-sensitive inputs, not from the snapshot", async () => {
    const missing = await runResearchBrief(
      input({ consentEdge: undefined, caseRecord: { id: CASE_ID, notes: ["first case body"] } }),
      deps(),
    );
    const missingOtherBody = await runResearchBrief(
      input({ consentEdge: undefined, caseRecord: { id: CASE_ID, notes: ["a different case body"] } }),
      deps(),
    );
    const withdrawn = await runResearchBrief(
      input({ consentEdge: withdraw(consentEdge(), "2026-11-20T10:00:00.000Z") }),
      deps(),
    );
    const later = await runResearchBrief(
      input({ consentEdge: undefined, at: "2026-11-26T10:00:00.000Z" }),
      deps(),
    );
    const released = await runResearchBrief(input(), deps());

    // Same pseudonym + instant + denial marker: same id whatever the case body
    // or denial reason; a different instant or a released brief differs.
    expect(missing.briefId).toMatch(/^lab-[0-9a-f]{16}$/);
    expect(missingOtherBody.briefId).toBe(missing.briefId);
    expect(withdrawn.briefId).toBe(missing.briefId);
    expect(later.briefId).not.toBe(missing.briefId);
    expect(released.briefId).not.toBe(missing.briefId);
  });
});

describe("lab engine released synthetic brief", () => {
  it("releases a synthetic-corpus brief that validates against the schema", async () => {
    const buildSnapshot = snapshotSpy();
    const brief = await runResearchBrief(input(), deps({ buildSnapshot }));
    expect(buildSnapshot).toHaveBeenCalledTimes(1);
    expect(brief.status).toBe("released");
    expectCeiling(brief);
    expect(brief.twinMetrics).not.toBeNull();
    expect(brief.twinMetrics?.groundedAccuracy).toBeGreaterThanOrEqual(0.5);
    // Synthetic only, and labelled as such on the brief itself.
    expect(brief.retrieval?.source).toBe("synthetic");

    const entry = SYNTHETIC_CORPUS.find((candidate) => candidate.id === "syn-guideline-breathlessness-workup-001");
    expect(entry).toBeDefined();
    const claim = brief.claims.find((candidate) => candidate.citations.includes(entry?.id ?? ""));
    expect(claim).toBeDefined();
    expect(claim?.grade).toBe("A");
    expect(claim?.status).toBe("supported");
    expect(claim?.claim).toBe(entry?.claimText);
    expect(claim?.counterexamples.length).toBeGreaterThan(0);

    const parsed = ResearchBriefV1Schema.parse(brief);
    expect(parsed.status).toBe("released");
    expect(parsed.clinicalAuthority).toBe(false);
  });

  it("forces a model-only claim to model_synthesis / needs_clinician", async () => {
    const brief = await runResearchBrief(
      input({
        draftClaims: [{ text: "A model guesses the clinic will certainly help this patient." }],
      }),
      deps(),
    );
    const claim = brief.claims.find((candidate) => candidate.claim.includes("model guesses"));
    expect(claim).toBeDefined();
    expect(claim?.grade).toBe("model_synthesis");
    expect(claim?.status).toBe("needs_clinician");
    expect(claim?.citations).toEqual([]);
  });

  it("downgrades a claim citing a fabricated corpus id, and keeps only resolvable citations", async () => {
    const brief = await runResearchBrief(
      input({
        draftClaims: [
          { text: "Fabricated citation claim.", citations: ["syn-guideline-does-not-exist-999"] },
          {
            text: "Mixed citation claim.",
            citations: ["syn-guideline-oxygen-002", "no-such-entry"],
          },
        ],
      }),
      deps(),
    );
    const fabricated = brief.claims.find((candidate) => candidate.claim === "Fabricated citation claim.");
    expect(fabricated?.grade).toBe("model_synthesis");
    expect(fabricated?.status).toBe("needs_clinician");
    expect(fabricated?.citations).toEqual([]);

    const mixed = brief.claims.find((candidate) => candidate.claim === "Mixed citation claim.");
    expect(mixed?.grade).toBe("A");
    expect(mixed?.status).toBe("supported");
    expect(mixed?.citations).toEqual(["syn-guideline-oxygen-002"]);
  });

  it("strips direct identifiers from the whole output JSON", async () => {
    const brief = await runResearchBrief(
      input({
        draftClaims: [
          { text: `${PATIENT_NAME} (${EMAIL}, ${PHONE}) should start oxygen today.` },
        ],
      }),
      deps(),
    );
    const serialized = JSON.stringify(brief);
    expect(serialized).not.toContain(PATIENT_NAME);
    expect(serialized).not.toContain(PHONE);
    expect(serialized).not.toContain(EMAIL);
    expect(serialized).not.toContain(SUBJECT_ID);
    expect(serialized).not.toContain(CASE_ID);
    expect(brief.caseRef).toMatch(/^subject:[0-9a-f]{64}$/);
    expectCeiling(brief);
  });

  it("is deterministic with a fixed retriever", async () => {
    const fixedDeps = deps({
      retriever: {
        search: () => [
          { entryId: "syn-trial-breathlessness-clinic-003", score: 2 },
          { entryId: "syn-guideline-oxygen-002", score: 1 },
        ],
      },
    });
    const first = await runResearchBrief(input(), fixedDeps);
    const second = await runResearchBrief(input(), fixedDeps);
    expect(first.status).toBe("released");
    expect(second).toEqual(first);
    expect(first.claims.map((claim) => claim.id)).toEqual(["claim-1", "claim-2"]);
  });
});

describe("lab engine twin gate", () => {
  it("withholds the brief when twin grounded accuracy is below threshold", async () => {
    // A decider whose label flips on every counterfactual (age band, notes, condition order).
    const flippingDecider: LabEngineDeps["decideSnapshot"] = (snapshot) => ({
      label: [snapshot.ageBand ?? "none", snapshot.notes.join(","), snapshot.conditions.join(",")].join("|"),
      confidence: 0.9,
      abstain: false,
    });
    const brief = await runResearchBrief(input(), deps({ decideSnapshot: flippingDecider }));
    expect(brief.status).toBe("withheld_instability");
    expect(brief.claims).toEqual([]);
    expect(brief.twinMetrics).not.toBeNull();
    expect(brief.twinMetrics?.pairCount).toBe(3);
    expect(brief.twinMetrics?.groundedAccuracy).toBeLessThan(0.5);
    expect(() => ResearchBriefV1Schema.parse(brief)).not.toThrow();
    expectCeiling(brief);
  });
});

describe("lab engine pseudonym secret (fail-closed)", () => {
  it("throws at construction when the secret is blank or missing", () => {
    expect(() => createLabEngine(deps({ pseudonymSecret: "" }))).toThrow(TypeError);
    expect(() => createLabEngine(deps({ pseudonymSecret: "   " }))).toThrow(TypeError);
    expect(() =>
      createLabEngine({ pseudonymSecret: undefined as unknown as string }),
    ).toThrow(TypeError);
    expect(() => createLabEngine(deps({ pseudonymSecret: "" }))).toThrow(
      "pseudonymisation secret must not be blank",
    );
  });

  it("throws from the standalone runner when the secret is blank", async () => {
    await expect(runResearchBrief(input(), deps({ pseudonymSecret: "  " }))).rejects.toThrow(
      TypeError,
    );
  });

  it("throws at construction for an out-of-range twin threshold", () => {
    expect(() => createLabEngine(deps({ twinThreshold: 1.5 }))).toThrow(RangeError);
  });

  it("runs a released brief through the constructed engine", async () => {
    const engine = createLabEngine(deps());
    const brief = await engine.runResearchBrief(input());
    expect(brief.status).toBe("released");
    expect(() => ResearchBriefV1Schema.parse(brief)).not.toThrow();
  });
});
