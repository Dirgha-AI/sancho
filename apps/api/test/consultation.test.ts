import {
  CaseRecord,
  ConsultationSaveResponseSchema,
  ErrorBodySchema,
  createAuditId,
  createCaseId,
  createConsentId,
  createUuidV4,
  type TenantRole,
} from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const NOW_ISO = "2026-11-30T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const PATIENT_A = "patient-a";
const PATIENT_B = "patient-b";
const CLINICIAN_A = "clinician-a";
const EXISTING_ISO = "2026-11-18T10:00:00.000Z";
const APPROVED_ISO = "2026-11-18T10:05:00.000Z";

function setupDemo() {
  const store = new MemoryCaseStore();
  return {
    store,
    app: createApp({ demoMode: true }, { store, now: () => NOW_MS }),
  };
}

function setupLive() {
  const store = new MemoryCaseStore();
  return {
    store,
    app: createApp({ demoMode: false, jwtSecret: SECRET }, { store, now: () => NOW_MS }),
  };
}

function postJson(body: unknown, extraHeaders: HeadersInit = {}): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", ...extraHeaders },
    body: JSON.stringify(body),
  };
}

function authHeaders(
  organizationId: string,
  subjectId: string,
  roles: readonly TenantRole[],
): HeadersInit {
  const token = signJwtForTests({
    secret: SECRET,
    organizationId,
    subjectId,
    roles,
    expiresAt: Math.floor(NOW_MS / 1000) + 300,
  });
  return { authorization: `Bearer ${token}` };
}

function makeRichExistingCase(caseId: string): {
  readonly record: CaseRecord;
  readonly spanStart: number;
  readonly spanEnd: number;
  readonly spanText: string;
} {
  const transcript = "I have had a synthetic fever since Tuesday.";
  const spanText = "synthetic fever";
  const spanStart = transcript.indexOf(spanText);
  const spanEnd = spanStart + spanText.length;

  const record = CaseRecord.parse({
    id: caseId,
    createdAtISO: EXISTING_ISO,
    languageDetected: "en",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [
      {
        id: createUuidV4(),
        key: "symptom",
        value: spanText,
        source: "patient_audio",
        confirmed: false,
        language: "en",
        originalText: spanText,
        draftLabel: "AI-drafted",
        reviewStatus: "drafted",
        evidenceRef: {
          answerId: createUuidV4(),
          span: { start: spanStart, end: spanEnd, text: spanText },
        },
      },
    ],
    consents: [
      {
        id: createConsentId(),
        kind: "cloud_processing",
        granted: true,
        recordedAtISO: EXISTING_ISO,
        language: "en",
      },
    ],
    answers: [{ questionId: "chest_pain", answer: "no", transcriptStatus: "none" }],
    transcriptOriginal: transcript,
    transcriptEnglish: "Synthetic English transcript",
    translationStatus: "complete",
    ocrCandidates: [
      {
        id: createUuidV4(),
        sourcePhotoBlobId: createUuidV4(),
        text: "Synthetic label 10mg",
        originalLanguage: "en",
        confirmed: false,
      },
    ],
    redFlagState: "triggered",
    redFlagEvidence: [{ kind: "question", questionId: "chest_pain" }],
    clinicianStatus: "approved",
    prescriptions: [
      {
        id: createUuidV4(),
        clinicianId: CLINICIAN_A,
        approvedAtISO: APPROVED_ISO,
        medicineName: "Synthetic Medicine",
        strength: "10 mg",
        dose: "1 tablet",
        frequency: "once a day",
        duration: "7 days",
        schedule: { timesOfDay: ["08:00"], startDate: "2026-11-18", durationDays: 7 },
        patientLanguage: "en",
        instructionText: "Take one tablet each morning.",
        instructionReview: "reviewed",
        acknowledgedUnreviewed: false,
      },
    ],
    provenance: [{ stage: "asr", provider: "demo-fixture", model: "synthetic-asr" }],
    auditEvents: [
      {
        id: createAuditId(),
        atISO: APPROVED_ISO,
        actorType: "clinician",
        actorId: CLINICIAN_A,
        action: "approve_instruction",
        caseId,
        metadata: { receipt_issued: true },
      },
    ],
  });

  return { record, spanStart, spanEnd, spanText };
}

describe("POST /v1/cases/:id/consultation", () => {
  it("creates a fresh case when none exists and formats Patient, Guide, and System lines", async () => {
    const { app, store } = setupDemo();
    const caseId = createCaseId();

    const response = await app.request(
      `/v1/cases/${caseId}/consultation`,
      postJson({
        caseId,
        languageTag: "hi-IN",
        messages: [
          { role: "system", content: "Synthetic triage started" },
          { role: "user", content: "Mild synthetic headache for two days" },
          { role: "assistant", content: "Please rest and note any fever." },
        ],
      }),
    );

    expect(response.status).toBe(200);
    expect(ConsultationSaveResponseSchema.parse(await response.json())).toEqual({
      ok: true,
      caseId,
      messageCount: 3,
    });

    const stored = await store.get(caseId);
    expect(stored).toBeDefined();
    expect(CaseRecord.parse(stored)).toEqual(stored);
    expect(stored?.createdAtISO).toBe(NOW_ISO);
    expect(stored?.languageDetected).toBe("hi");
    expect(stored?.languagesSpoken).toEqual(["hi"]);
    expect(stored?.scriptsObserved).toEqual(["Deva"]);
    expect(stored?.capabilityAtCapture).toBe("full_voice");
    expect(stored?.clinicianStatus).toBe("needs_review");
    expect(stored?.translationStatus).toBe("not_requested");
    expect(stored?.redFlagState).toBe("not_screened");
    expect(stored?.transcriptOriginal).toBe(
      [
        "System: Synthetic triage started",
        "Patient: Mild synthetic headache for two days",
        "Guide: Please rest and note any fever.",
      ].join("\n"),
    );
    expect(stored?.auditEvents.map((event) => event.action)).toEqual(["case_created"]);
    expect(stored?.auditEvents[0]?.metadata).toEqual({ created: true });
  });

  it("falls back to a record-only language entry when the language tag is unknown", async () => {
    const { app, store } = setupDemo();
    const caseId = createCaseId();

    const response = await app.request(
      `/v1/cases/${caseId}/consultation`,
      postJson({
        caseId,
        languageTag: "xx-unknown",
        messages: [{ role: "user", content: "Synthetic unknown language symptom" }],
      }),
    );

    expect(response.status).toBe(200);
    const stored = await store.get(caseId);
    expect(stored?.languageDetected).toBe("xx-unknown");
    expect(stored?.languagesSpoken).toEqual(["xx-unknown"]);
    expect(stored?.scriptsObserved).toEqual(["Zzzz"]);
    expect(stored?.capabilityAtCapture).toBe("record_only");
  });

  it("appends to an existing case while preserving spans, prescriptions, status, and deduplicating languages", async () => {
    const { app, store } = setupDemo();
    const caseId = createCaseId();
    const { record, spanStart, spanEnd, spanText } = makeRichExistingCase(caseId);
    await store.upsert(record);

    const firstAppend = await app.request(
      `/v1/cases/${caseId}/consultation`,
      postJson({
        caseId,
        languageTag: "hi",
        messages: [
          { role: "user", content: "Synthetic follow-up note in Hindi" },
          { role: "assistant", content: "Noted for the clinician." },
        ],
      }),
    );

    expect(firstAppend.status).toBe(200);
    expect(ConsultationSaveResponseSchema.parse(await firstAppend.json())).toEqual({
      ok: true,
      caseId,
      messageCount: 2,
    });

    const afterFirst = await store.get(caseId);
    expect(afterFirst).toBeDefined();
    expect(CaseRecord.parse(afterFirst)).toEqual(afterFirst);
    expect(afterFirst?.transcriptOriginal).toBe(
      `${record.transcriptOriginal}\n\n--- Consultation ---\n\nPatient: Synthetic follow-up note in Hindi\nGuide: Noted for the clinician.`,
    );
    expect(afterFirst?.transcriptOriginal?.slice(spanStart, spanEnd)).toBe(spanText);
    expect(afterFirst?.createdAtISO).toBe(record.createdAtISO);
    expect(afterFirst?.languageDetected).toBe("en");
    expect(afterFirst?.languagesSpoken).toEqual(["en", "hi"]);
    expect(afterFirst?.scriptsObserved).toEqual(["Latn", "Deva"]);
    expect(afterFirst?.capabilityAtCapture).toBe("full_voice");
    expect(afterFirst?.facts).toEqual(record.facts);
    expect(afterFirst?.consents).toEqual(record.consents);
    expect(afterFirst?.answers).toEqual(record.answers);
    expect(afterFirst?.transcriptEnglish).toBe(record.transcriptEnglish);
    expect(afterFirst?.translationStatus).toBe(record.translationStatus);
    expect(afterFirst?.ocrCandidates).toEqual(record.ocrCandidates);
    expect(afterFirst?.redFlagState).toBe(record.redFlagState);
    expect(afterFirst?.redFlagEvidence).toEqual(record.redFlagEvidence);
    expect(afterFirst?.clinicianStatus).toBe("approved");
    expect(afterFirst?.prescriptions).toEqual(record.prescriptions);
    expect(afterFirst?.provenance).toEqual(record.provenance);
    expect(afterFirst?.auditEvents[0]).toEqual(record.auditEvents[0]);
    expect(afterFirst?.auditEvents[1]).toEqual(
      expect.objectContaining({ action: "case_updated", metadata: { created: false } }),
    );

    // Repeating an already observed language/script adds no duplicates and keeps appending cleanly.
    const secondAppend = await app.request(
      `/v1/cases/${caseId}/consultation`,
      postJson({
        caseId,
        languageTag: "en",
        messages: [{ role: "user", content: "Second synthetic note" }],
      }),
    );

    expect(secondAppend.status).toBe(200);
    const afterSecond = await store.get(caseId);
    expect(afterSecond?.languagesSpoken).toEqual(["en", "hi"]);
    expect(afterSecond?.scriptsObserved).toEqual(["Latn", "Deva"]);
    expect(afterSecond?.transcriptOriginal).toBe(
      `${afterFirst?.transcriptOriginal}\n\n--- Consultation ---\n\nPatient: Second synthetic note`,
    );
    expect(afterSecond?.transcriptOriginal?.slice(spanStart, spanEnd)).toBe(spanText);
  });

  it("sets transcriptOriginal cleanly when updating an existing case with no prior transcript", async () => {
    const { app, store } = setupDemo();
    const caseId = createCaseId();
    const existing = CaseRecord.parse({
      id: caseId,
      createdAtISO: EXISTING_ISO,
      languagesSpoken: ["en"],
      scriptsObserved: ["Latn"],
      capabilityAtCapture: "full_voice",
      facts: [],
      consents: [],
      answers: [{ questionId: "chest_pain", answer: "no", transcriptStatus: "none" }],
      translationStatus: "not_requested",
      ocrCandidates: [],
      redFlagState: "negative_by_explicit_answer",
      redFlagEvidence: [{ kind: "question", questionId: "chest_pain" }],
      clinicianStatus: "needs_review",
      prescriptions: [],
      provenance: [],
      auditEvents: [],
    });
    await store.upsert(existing);

    const response = await app.request(
      `/v1/cases/${caseId}/consultation`,
      postJson({
        caseId,
        languageTag: "en",
        messages: [{ role: "user", content: "First transcript on tap-only case" }],
      }),
    );

    expect(response.status).toBe(200);
    const stored = await store.get(caseId);
    expect(stored?.transcriptOriginal).toBe("Patient: First transcript on tap-only case");
    expect(stored?.answers).toEqual(existing.answers);
    expect(stored?.redFlagState).toBe("negative_by_explicit_answer");
  });

  it("rejects mismatched caseId, invalid path id, and malformed payloads with 400", async () => {
    const { app, store } = setupDemo();
    const pathCaseId = createCaseId();
    const bodyCaseId = createCaseId();

    const mismatch = await app.request(
      `/v1/cases/${pathCaseId}/consultation`,
      postJson({
        caseId: bodyCaseId,
        languageTag: "en",
        messages: [{ role: "user", content: "Synthetic symptom" }],
      }),
    );
    expect(mismatch.status).toBe(400);
    expect(ErrorBodySchema.parse(await mismatch.json())).toEqual({
      error: expect.objectContaining({ code: "invalid_request", fields: ["caseId"] }),
    });
    expect(await store.get(pathCaseId)).toBeUndefined();
    expect(await store.get(bodyCaseId)).toBeUndefined();

    const badPathId = await app.request(
      "/v1/cases/not-a-uuid/consultation",
      postJson({
        caseId: pathCaseId,
        languageTag: "en",
        messages: [{ role: "user", content: "Synthetic symptom" }],
      }),
    );
    expect(badPathId.status).toBe(400);
    expect(ErrorBodySchema.parse(await badPathId.json())).toEqual({
      error: expect.objectContaining({ code: "invalid_request", fields: ["id"] }),
    });

    const emptyMessages = await app.request(
      `/v1/cases/${pathCaseId}/consultation`,
      postJson({
        caseId: pathCaseId,
        languageTag: "en",
        messages: [],
      }),
    );
    expect(emptyMessages.status).toBe(400);
    expect(ErrorBodySchema.parse(await emptyMessages.json())).toEqual({
      error: expect.objectContaining({ code: "invalid_request", fields: ["messages"] }),
    });

    const invalidRole = await app.request(
      `/v1/cases/${pathCaseId}/consultation`,
      postJson({
        caseId: pathCaseId,
        languageTag: "en",
        messages: [{ role: "SYNTHETIC-INVALID-ROLE", content: "Synthetic symptom" }],
      }),
    );
    expect(invalidRole.status).toBe(400);
    const invalidRoleText = await invalidRole.text();
    expect(invalidRoleText).not.toContain("SYNTHETIC-INVALID-ROLE");
    expect(ErrorBodySchema.parse(JSON.parse(invalidRoleText))).toEqual({
      error: expect.objectContaining({ code: "invalid_request" }),
    });
  });

  it("enforces tenant and subject isolation in non-demo live mode", async () => {
    const { app, store } = setupLive();
    const caseId = createCaseId();
    const payload = {
      caseId,
      languageTag: "en",
      messages: [{ role: "user", content: "Synthetic initial consultation" }],
    };

    // Unauthenticated callers are rejected at the tenant middleware.
    expect((await app.request(`/v1/cases/${caseId}/consultation`, postJson(payload))).status).toBe(401);

    // Read-only roles cannot write consultations even for a fresh case ID.
    const readonly = await app.request(
      `/v1/cases/${caseId}/consultation`,
      postJson(payload, authHeaders("org-a", "readonly-1", ["support_readonly"])),
    );
    expect(readonly.status).toBe(403);
    expect(await store.get(caseId)).toBeUndefined();

    // Patient A in org-a creates the consultation case.
    const patientCreate = await app.request(
      `/v1/cases/${caseId}/consultation`,
      postJson(payload, authHeaders("org-a", PATIENT_A, ["patient"])),
    );
    expect(patientCreate.status).toBe(200);
    expect(await store.organizationFor(caseId)).toBe("org-a");
    expect(await store.subjectFor(caseId)).toBe(PATIENT_A);

    // Another tenant (even as clinician/org_admin) is denied with 403 and leaves the case untouched.
    const crossTenant = await app.request(
      `/v1/cases/${caseId}/consultation`,
      postJson(
        {
          caseId,
          languageTag: "en",
          messages: [{ role: "user", content: "Cross-tenant tamper" }],
        },
        authHeaders("org-b", "clinician-b", ["clinician"]),
      ),
    );
    expect(crossTenant.status).toBe(403);
    expect(ErrorBodySchema.parse(await crossTenant.json())).toEqual({
      error: expect.objectContaining({ code: "tenant_access_denied" }),
    });

    // Another patient in the same org receives 404 (subject isolation, no existence oracle).
    const otherPatient = await app.request(
      `/v1/cases/${caseId}/consultation`,
      postJson(
        {
          caseId,
          languageTag: "en",
          messages: [{ role: "user", content: "Same-org subject tamper" }],
        },
        authHeaders("org-a", PATIENT_B, ["patient"]),
      ),
    );
    expect(otherPatient.status).toBe(404);
    expect(ErrorBodySchema.parse(await otherPatient.json())).toEqual({
      error: expect.objectContaining({ code: "not_found" }),
    });
    expect((await store.get(caseId))?.transcriptOriginal).toBe("Patient: Synthetic initial consultation");

    // Same-org clinician can append to the case without rebinding the patient subject.
    const clinicianAppend = await app.request(
      `/v1/cases/${caseId}/consultation`,
      postJson(
        {
          caseId,
          languageTag: "en",
          messages: [{ role: "assistant", content: "Clinician follow-up note" }],
        },
        authHeaders("org-a", CLINICIAN_A, ["clinician"]),
      ),
    );
    expect(clinicianAppend.status).toBe(200);
    expect(await store.subjectFor(caseId)).toBe(PATIENT_A);
    expect((await store.get(caseId))?.transcriptOriginal).toBe(
      "Patient: Synthetic initial consultation\n\n--- Consultation ---\n\nGuide: Clinician follow-up note",
    );

    // An unbound legacy case in live mode fails closed for patients but remains updatable by same-org clinicians.
    const legacyId = createCaseId();
    const { record: legacy } = makeRichExistingCase(legacyId);
    await store.upsert(legacy, "org-a");
    const patientClaim = await app.request(
      `/v1/cases/${legacyId}/consultation`,
      postJson(
        {
          caseId: legacyId,
          languageTag: "en",
          messages: [{ role: "user", content: "Patient claim attempt" }],
        },
        authHeaders("org-a", PATIENT_A, ["patient"]),
      ),
    );
    expect(patientClaim.status).toBe(404);

    const clinicianLegacyAppend = await app.request(
      `/v1/cases/${legacyId}/consultation`,
      postJson(
        {
          caseId: legacyId,
          languageTag: "en",
          messages: [{ role: "assistant", content: "Clinician legacy note" }],
        },
        authHeaders("org-a", CLINICIAN_A, ["clinician"]),
      ),
    );
    expect(clinicianLegacyAppend.status).toBe(200);
    expect((await store.get(legacyId))?.transcriptOriginal).toContain("--- Consultation ---\n\nGuide: Clinician legacy note");
  });

  it("is idempotent for whole-thread snapshot saves: growth replaces, identical retry is a no-op (X7)", async () => {
    const { app, store } = setupDemo();
    const caseId = createCaseId();
    const snapshot1 = {
      caseId,
      languageTag: "en",
      messages: [
        { role: "user", content: "Synthetic snapshot fever" },
        { role: "assistant", content: "Synthetic snapshot reply one" },
      ],
    };
    const first = await app.request(`/v1/cases/${caseId}/consultation`, postJson(snapshot1, { "Idempotency-Key": `consult:${caseId}:2:abc12345` }));
    expect(first.status).toBe(200);
    const afterFirst = await store.get(caseId);
    const t1 = "Patient: Synthetic snapshot fever\nGuide: Synthetic snapshot reply one";
    expect(afterFirst?.transcriptOriginal).toBe(t1);
    expect(afterFirst?.auditEvents).toHaveLength(1);

    // Identical retry after a lost response: same key, same body -> no change, no new audit event.
    const retry = await app.request(`/v1/cases/${caseId}/consultation`, postJson(snapshot1, { "Idempotency-Key": `consult:${caseId}:2:abc12345` }));
    expect(retry.status).toBe(200);
    const afterRetry = await store.get(caseId);
    expect(afterRetry?.transcriptOriginal).toBe(t1);
    expect(afterRetry?.auditEvents).toHaveLength(1);

    // Grown snapshot (next reply re-saved with the whole thread): replaces, never duplicates T1.
    const snapshot2 = {
      caseId,
      languageTag: "en",
      messages: [
        ...snapshot1.messages,
        { role: "user", content: "Synthetic snapshot follow-up" },
        { role: "assistant", content: "Synthetic snapshot reply two" },
      ],
    };
    const grown = await app.request(`/v1/cases/${caseId}/consultation`, postJson(snapshot2, { "Idempotency-Key": `consult:${caseId}:4:def67890` }));
    expect(grown.status).toBe(200);
    const t2 = `${t1}\nPatient: Synthetic snapshot follow-up\nGuide: Synthetic snapshot reply two`;
    expect((await store.get(caseId))?.transcriptOriginal).toBe(t2);
  });

  it("snapshot growth against a rich intake transcript replaces only the consultation section, spans intact (X7)", async () => {
    const { app, store } = setupDemo();
    const caseId = createCaseId();
    const { record, spanStart, spanEnd, spanText } = makeRichExistingCase(caseId);
    await store.upsert(record);

    const first = await app.request(`/v1/cases/${caseId}/consultation`, postJson({
      caseId, languageTag: "en",
      messages: [{ role: "user", content: "Snapshot turn one" }, { role: "assistant", content: "Snapshot answer one" }],
    }));
    expect(first.status).toBe(200);
    const grown = await app.request(`/v1/cases/${caseId}/consultation`, postJson({
      caseId, languageTag: "en",
      messages: [
        { role: "user", content: "Snapshot turn one" },
        { role: "assistant", content: "Snapshot answer one" },
        { role: "user", content: "Snapshot turn two" },
      ],
    }));
    expect(grown.status).toBe(200);
    const stored = await store.get(caseId);
    expect(stored?.transcriptOriginal).toBe(
      `${record.transcriptOriginal}\n\n--- Consultation ---\n\nPatient: Snapshot turn one\nGuide: Snapshot answer one\nPatient: Snapshot turn two`,
    );
    expect(stored?.transcriptOriginal?.slice(spanStart, spanEnd)).toBe(spanText);
  });

  it("rejects an oversized/blank Idempotency-Key on consultation saves (X7)", async () => {
    const { app, store } = setupDemo();
    const caseId = createCaseId();
    const payload = { caseId, languageTag: "en", messages: [{ role: "user", content: "Synthetic key check" }] };
    const oversized = await app.request(`/v1/cases/${caseId}/consultation`, postJson(payload, { "Idempotency-Key": "k".repeat(300) }));
    expect(oversized.status).toBe(400);
    expect(ErrorBodySchema.parse(await oversized.json())).toEqual({
      error: expect.objectContaining({ code: "invalid_request", fields: ["Idempotency-Key"] }),
    });
    expect(await store.get(caseId)).toBeUndefined();
  });
});
