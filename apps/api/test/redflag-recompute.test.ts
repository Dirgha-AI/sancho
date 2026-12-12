import {
  compileBrief,
  createCaseId,
  createConsentId,
  createUuidV4,
  type CaseRecord,
  type IntakeAnswer,
  type ReportedFact,
} from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const AT = "2026-11-18T10:00:00.000Z";

function answer(questionId: string, value: IntakeAnswer["answer"]): IntakeAnswer {
  return { questionId, answer: value, transcriptStatus: "none" };
}

function makeCase(overrides: Partial<CaseRecord> = {}): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: AT,
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [
      { id: createConsentId(), kind: "cloud_processing", granted: true, recordedAtISO: AT, language: "en" },
    ],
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

function liveSetup() {
  const store = new MemoryCaseStore();
  const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store });
  const headers: HeadersInit = {
    "content-type": "application/json",
    authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId: "org-a", subjectId: "patient-a", roles: ["patient"] })}`,
  };
  return { store, app, headers };
}

function demoSetup() {
  const store = new MemoryCaseStore();
  const app = createApp({ demoMode: true }, { store });
  return { store, app, headers: { "content-type": "application/json" } as HeadersInit };
}

function post(app: ReturnType<typeof createApp>, headers: HeadersInit, record: CaseRecord) {
  return app.request("/v1/cases", { method: "POST", headers, body: JSON.stringify(record) });
}

const yesAnswers = [answer("q_breathing", "yes"), answer("q_chest_pain", "no")];

describe("P0-2 server recompute of redFlagState on POST /v1/cases", () => {
  it("live: forged negative_by_explicit_answer with a yes answer is rejected 400 and nothing is stored", async () => {
    const { app, store, headers } = liveSetup();
    const record = makeCase({ answers: yesAnswers, redFlagState: "negative_by_explicit_answer" });

    const response = await post(app, headers, record);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "invalid_request", message: expect.any(String), fields: ["redFlagState"] },
    });
    await expect(store.get(record.id)).resolves.toBeUndefined();
    expect((await app.request(`/v1/cases/${record.id}`, { headers })).status).toBe(404);
  });

  it("live: forged triggered with no answers is rejected 400 and nothing is stored", async () => {
    const { app, store, headers } = liveSetup();
    const record = makeCase({
      redFlagState: "triggered",
      redFlagEvidence: [{ kind: "question", questionId: "q_breathing" }],
    });

    const response = await post(app, headers, record);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "invalid_request", fields: ["redFlagState"] }) }),
    );
    await expect(store.get(record.id)).resolves.toBeUndefined();
  });

  it("demo: forged triggered with no answers is overwritten with the derived unclear state", async () => {
    const { app, store, headers } = demoSetup();
    const record = makeCase({
      redFlagState: "triggered",
      redFlagEvidence: [{ kind: "question", questionId: "q_breathing" }],
    });

    const response = await post(app, headers, record);

    expect(response.status).toBe(201);
    const stored = await store.get(record.id);
    expect(stored?.redFlagState).toBe("unclear");
    expect(stored?.redFlagEvidence).toEqual([]);
    expect((await response.json()).redFlagState).toBe("unclear");
  });

  it("demo: forged negative with a yes answer is stored triggered; answers and transcript are preserved verbatim", async () => {
    const { app, store, headers } = demoSetup();
    const record = makeCase({
      answers: yesAnswers,
      redFlagState: "negative_by_explicit_answer",
      transcriptOriginal: "Synthetic transcript mentioning chest pain.",
    });

    const response = await post(app, headers, record);

    expect(response.status).toBe(201);
    const stored = await store.get(record.id);
    expect(stored?.redFlagState).toBe("triggered");
    expect(stored?.redFlagEvidence).toEqual([{ kind: "question", questionId: "q_breathing" }]);
    // Evidence input is never mutated by derivation.
    expect(stored?.answers).toEqual(yesAnswers);
    expect(stored?.transcriptOriginal).toBe("Synthetic transcript mentioning chest pain.");
    // The brief renders the server-derived state, never the client claim.
    if (stored === undefined) throw new Error("stored case is missing");
    expect(compileBrief(stored, []).redFlags.state).toBe("triggered");
  });

  it("live: honest triggered payload and the not_screened placeholder both store the derived triggered state", async () => {
    const { app, store, headers } = liveSetup();

    const honest = makeCase({
      answers: yesAnswers,
      redFlagState: "triggered",
      redFlagEvidence: [{ kind: "question", questionId: "q_breathing" }],
    });
    expect((await post(app, headers, honest)).status).toBe(201);
    expect((await store.get(honest.id))?.redFlagState).toBe("triggered");

    const placeholder = makeCase({ answers: yesAnswers });
    expect(placeholder.redFlagState).toBe("not_screened");
    expect((await post(app, headers, placeholder)).status).toBe(201);
    const storedPlaceholder = await store.get(placeholder.id);
    expect(storedPlaceholder?.redFlagState).toBe("triggered");
    expect(storedPlaceholder?.redFlagEvidence).toEqual([{ kind: "question", questionId: "q_breathing" }]);
  });

  it("machine_draft pack never clears: all-no answers plus a triggered phrase cannot be stored negative", async () => {
    const allNo = [answer("q_breathing", "no"), answer("q_chest_pain", "no")];
    const transcriptOriginal = "I have chest pain";
    const forged = makeCase({ answers: allNo, transcriptOriginal, redFlagState: "negative_by_explicit_answer" });

    const live = liveSetup();
    const liveResponse = await post(live.app, live.headers, forged);
    expect(liveResponse.status).toBe(400);
    await expect(live.store.get(forged.id)).resolves.toBeUndefined();

    const demo = demoSetup();
    expect((await post(demo.app, demo.headers, forged)).status).toBe(201);
    const stored = await demo.store.get(forged.id);
    // Spoken phrases are inert under the draft pack: neither triggered nor cleared.
    expect(stored?.redFlagState).toBe("unclear");
    expect(stored?.redFlagEvidence).toEqual([]);
    expect(stored?.answers).toEqual(allNo);
    expect(stored?.transcriptOriginal).toBe(transcriptOriginal);
  });
});

describe("P0-2 trust-escalation strip on case-create facts", () => {
  const clinicianFact: ReportedFact = {
    id: createUuidV4(),
    key: "symptom",
    value: "synthetic fever",
    source: "clinician",
    confirmed: true,
    language: "en",
    reviewStatus: "confirmed",
  };
  const confirmedCaregiverFact: ReportedFact = {
    id: createUuidV4(),
    key: "onset",
    value: "synthetic two days",
    source: "caregiver",
    confirmed: true,
    language: "en",
    originalText: "synthetic two days ago",
    reviewStatus: "edited",
    clinicianValue: "synthetic three days",
  };

  it("live: clinician-source confirmed fact is downgraded to an unconfirmed candidate, never a clinician observation", async () => {
    const { app, store, headers } = liveSetup();
    const record = makeCase({ facts: [clinicianFact, confirmedCaregiverFact] });

    const response = await post(app, headers, record);

    expect(response.status).toBe(201);
    const stored = await store.get(record.id);
    const [downgradedClinician, downgradedConfirmed] = stored?.facts ?? [];
    expect(downgradedClinician?.source).not.toBe("clinician");
    expect(downgradedClinician?.confirmed).toBe(false);
    expect(downgradedClinician?.reviewStatus).toBe("drafted");
    expect(downgradedClinician?.clinicianValue).toBeUndefined();
    expect(downgradedConfirmed?.source).toBe("caregiver");
    expect(downgradedConfirmed?.confirmed).toBe(false);
    expect(downgradedConfirmed?.reviewStatus).toBe("drafted");
    expect(downgradedConfirmed?.clinicianValue).toBeUndefined();
    // Fact values themselves are preserved; only the trust claim is stripped.
    expect(downgradedClinician?.value).toBe("synthetic fever");
    expect(downgradedConfirmed?.value).toBe("synthetic two days");

    if (stored === undefined) throw new Error("stored case is missing");
    const brief = compileBrief(stored, []);
    expect(brief.clinicianObservations).toEqual([]);
    expect(brief.reportedFacts).toHaveLength(2);
    expect(brief.reportedFacts.every((fact) => fact.confirmed === false)).toBe(true);
  });

  it("demo: clinician fact arriving via POST is downgraded (201), while a store-direct demo seed is unchanged", async () => {
    const { app, store, headers } = demoSetup();

    const viaRoute = makeCase({ facts: [clinicianFact] });
    expect((await post(app, headers, viaRoute)).status).toBe(201);
    expect((await store.get(viaRoute.id))?.facts[0]?.source).not.toBe("clinician");
    expect((await store.get(viaRoute.id))?.facts[0]?.confirmed).toBe(false);

    // Demo-seed path: server-side writes bypass the route by design and keep their seeded shape.
    const seed = makeCase({ facts: [clinicianFact, confirmedCaregiverFact] });
    await store.upsert(seed);
    const storedSeed = await store.get(seed.id);
    expect(storedSeed?.facts).toEqual([clinicianFact, confirmedCaregiverFact]);
    expect((await app.request(`/v1/cases/${seed.id}`)).status).toBe(200);
    const fetched = await (await app.request(`/v1/cases/${seed.id}`)).json();
    expect(fetched.facts).toEqual([clinicianFact, confirmedCaregiverFact]);
  });
});
