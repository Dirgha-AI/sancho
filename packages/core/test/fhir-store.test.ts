import { describe, expect, it } from "vitest";
import {
  CaseRecord,
  ConsentArtefactRef,
  FhirStoreError,
  InMemoryFhirStore,
  PACK_ID_TAG_SYSTEM,
  bundledLanguagePacks,
  mapCaseToFhirResources,
  packForLanguage,
  toFhirTransactionBundle,
  validateFhirResources,
  type FhirResource,
  type FhirWriteContext,
} from "../src/index.js";

const AT = "2026-12-05T10:00:00.000Z";
const CASE_ID = "22222222-2222-4222-8222-222222222222";
const FACT_1 = "33333333-3333-4333-8333-333333333333";
const FACT_2 = "44444444-4444-4444-8444-444444444444";
const ANSWER_1 = "55555555-5555-4555-8555-555555555555";
const ANSWER_2 = "66666666-6666-4666-8666-666666666666";
const ORIGINAL = "सीने में दर्द है";
const SYMPTOM_TEXT = "सीने में दर्द";
const ARTEFACT_ID = "consent-artefact-synthetic-1";
const ARTEFACT_DIGEST = "a".repeat(64);
const RECEIPT_ID = "77777777-7777-4777-8777-777777777777";
const RECEIPT_DIGEST = "b".repeat(64);

const writeContext: FhirWriteContext = {
  actorId: "clinician-1",
  actorRole: "clinician",
  atISO: AT,
  sessionId: "session-synthetic-1",
  packId: "hi-Latn",
  packReviewState: "machine_draft",
};

function hindiSpokenRecord(overrides: Record<string, unknown> = {}): CaseRecord {
  return CaseRecord.parse({
    id: CASE_ID,
    createdAtISO: AT,
    languageDetected: "hi",
    languagesSpoken: ["hi", "en"],
    scriptsObserved: ["Deva"],
    capabilityAtCapture: "full_voice",
    facts: [
      {
        id: FACT_1,
        key: "symptom",
        value: "chest pain",
        source: "patient_audio",
        confirmed: false,
        language: "hi",
        originalText: SYMPTOM_TEXT,
        reviewStatus: "drafted",
        packId: "hi-Deva",
        packReviewState: "machine_draft",
        evidenceRef: {
          answerId: ANSWER_1,
          span: { start: 0, end: SYMPTOM_TEXT.length, text: SYMPTOM_TEXT },
        },
      },
      {
        id: FACT_2,
        key: "duration",
        value: "ek ghanta",
        source: "patient_audio",
        confirmed: true,
        language: "hi",
        originalText: "ek ghanta se",
        reviewStatus: "confirmed",
        packId: "hi-Deva",
        packReviewState: "machine_draft",
        evidenceRef: { answerId: ANSWER_2 },
      },
    ],
    consents: [],
    answers: [],
    transcriptOriginal: ORIGINAL,
    transcriptEnglish: "There is chest pain.",
    translationStatus: "complete",
    ocrCandidates: [],
    redFlagState: "unclear",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [{ stage: "asr", provider: "synthetic-provider", model: "synthetic-model" }],
    auditEvents: [],
    ...overrides,
  });
}

function hiLatnPackContext() {
  const pack = packForLanguage(bundledLanguagePacks, "hi-Latn");
  if (pack === undefined) throw new Error("missing hi-Latn pack");
  return { packId: pack.packId, packReviewState: pack.reviewState };
}

function fullMappingInput() {
  return {
    record: hindiSpokenRecord(),
    consentArtefactRef: { artefactId: ARTEFACT_ID, digest: ARTEFACT_DIGEST },
    receiptRef: { receiptId: RECEIPT_ID, digest: RECEIPT_DIGEST },
    signOff: { clinicianId: "clinician-1", atISO: "2026-12-05T10:05:00.000Z" },
    abhaNumber: null,
    packContext: hiLatnPackContext(),
    sessionId: "session-synthetic-1",
  } as const;
}

function byType(resources: readonly FhirResource[], type: string): FhirResource[] {
  return resources.filter((resource) => resource.resourceType === type);
}

function metaTags(resource: FhirResource): { system: string; code: string }[] {
  const meta = resource.meta as { tag?: { system: string; code: string }[] } | undefined;
  return meta?.tag ?? [];
}

function identifiersOf(resource: FhirResource | undefined): { system: string; value: string }[] {
  if (resource === undefined || !Array.isArray(resource.identifier)) {
    return [];
  }
  return resource.identifier as { system: string; value: string }[];
}

function collectKeys(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) {
    value.forEach((item) => collectKeys(item, out));
  } else if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      out.add(key);
      collectKeys(entry, out);
    }
  }
}

describe("Sancho to FHIR mapping (sancho-M6)", () => {
  it("maps a Hindi spoken intake to Patient, Encounter, Observations and a source quote with resolving references", () => {
    const resources = mapCaseToFhirResources(fullMappingInput());
    expect(validateFhirResources(resources)).toEqual([]);

    const patient = byType(resources, "Patient")[0];
    expect(patient?.id).toBe(CASE_ID);
    const abha = identifiersOf(patient).find((identifier) => identifier.system === "urn:sancho:abha-number");
    expect(abha?.value).toBe("");

    const encounter = byType(resources, "Encounter")[0];
    expect(encounter).toMatchObject({ status: "in-progress", period: { start: AT } });
    expect(encounter?.subject).toEqual({ reference: `urn:uuid:${CASE_ID}` });

    const observations = byType(resources, "Observation");
    expect(observations).toHaveLength(2);
    expect(observations[0]).toMatchObject({
      id: `observation-${FACT_1}`,
      status: "preliminary",
      derivedFrom: [{ reference: `urn:uuid:source-quote-${CASE_ID}` }],
      valueString: "chest pain",
    });
    expect(observations[1]).toMatchObject({ id: `observation-${FACT_2}`, status: "final" });
    expect(byType(resources, "DocumentReference")[0]?.id).toBe(`source-quote-${CASE_ID}`);
  });

  it("keeps the machine-draft pack review state visible in meta and never upgrades it", () => {
    const resources = mapCaseToFhirResources(fullMappingInput());
    const observation = byType(resources, "Observation")[0];
    expect(metaTags(observation as FhirResource)).toContainEqual({
      system: "urn:sancho:pack-review-state",
      code: "machine_draft",
    });
    expect(metaTags(observation as FhirResource)).toContainEqual({
      system: "urn:sancho:fhir-mapping-version",
      code: "1.0.0",
    });
    expect(JSON.stringify(resources)).not.toContain("clinician_reviewed");
  });

  it("stamps the language-pack id next to the review state on spoken-intake facts", () => {
    const pack = hiLatnPackContext();
    const resources = mapCaseToFhirResources(fullMappingInput());
    const spoken = byType(resources, "Observation").filter((resource) =>
      metaTags(resource).some((tag) => tag.system === "urn:sancho:pack-review-state"),
    );
    expect(spoken.length).toBeGreaterThan(0);
    for (const observation of spoken) {
      expect(metaTags(observation)).toContainEqual({ system: "urn:sancho:pack-id", code: pack.packId });
      expect(metaTags(observation)).toContainEqual({
        system: "urn:sancho:pack-review-state",
        code: pack.packReviewState,
      });
    }
    // The mapping does not invent a pack id where there is no spoken-intake pack context.
    for (const resource of byType(resources, "Patient").concat(byType(resources, "Consent"))) {
      expect(metaTags(resource).some((tag) => tag.system === "urn:sancho:pack-id")).toBe(false);
    }
  });

  it("records the clinician_review_unclear routing as Flag + Communication, and emergency when triggered", () => {
    const resources = mapCaseToFhirResources(fullMappingInput());
    const flag = byType(resources, "Flag")[0];
    expect(flag).toMatchObject({ status: "active", subject: { reference: `urn:uuid:${CASE_ID}` } });
    const code = flag?.code as { coding: { system: string }[] } | undefined;
    expect(code?.coding[0]?.system).toBe("pending-licence");
    const communication = byType(resources, "Communication")[0];
    expect(JSON.stringify(communication)).toContain("clinician_review_unclear");

    const triggered = mapCaseToFhirResources({
      ...fullMappingInput(),
      record: hindiSpokenRecord({ redFlagState: "triggered" }),
    });
    expect(JSON.stringify(byType(triggered, "Communication")[0])).toContain("Red-flag routing: emergency");

    const negative = mapCaseToFhirResources({
      ...fullMappingInput(),
      record: hindiSpokenRecord({ redFlagState: "negative_by_explicit_answer" }),
    });
    expect(byType(negative, "Flag")).toEqual([]);
    expect(byType(negative, "Communication")).toEqual([]);
  });

  it("references the consent artefact by id and digest only — content cannot be embedded", () => {
    const resources = mapCaseToFhirResources(fullMappingInput());
    const consent = byType(resources, "Consent")[0];
    const serialised = JSON.stringify(consent);
    expect(serialised).toContain(ARTEFACT_ID);
    expect(serialised).toContain(ARTEFACT_DIGEST);
    const keys = new Set<string>();
    collectKeys(consent, keys);
    for (const forbidden of ["data", "signature", "content", "valueString"]) {
      // valueString is a legitimate FHIR extension element name in general;
      // the artefact extensions use it, so only content-bearing keys are banned.
      if (forbidden === "valueString") continue;
      expect(keys.has(forbidden)).toBe(false);
    }
    expect(() =>
      ConsentArtefactRef.parse({ artefactId: ARTEFACT_ID, digest: ARTEFACT_DIGEST, content: "ARTEFACT-CONTENT-SENTINEL" }),
    ).toThrow();
    expect(mapCaseToFhirResources(fullMappingInput()).length).toBeGreaterThan(0);
  });

  it("binds clinician sign-off as Provenance plus a hash-only Binary receipt reference", () => {
    const resources = mapCaseToFhirResources(fullMappingInput());
    const binary = byType(resources, "Binary")[0];
    expect(binary?.contentType).toBe("application/x-sancho-receipt-reference");
    expect(binary?.data).toBeUndefined();
    expect(JSON.stringify(binary)).toContain(RECEIPT_ID);
    expect(JSON.stringify(binary)).toContain(RECEIPT_DIGEST);

    const provenance = byType(resources, "Provenance")[0];
    expect(provenance?.recorded).toBe("2026-12-05T10:05:00.000Z");
    expect(JSON.stringify(provenance?.agent)).toContain("clinician-1");
    const targetList = provenance?.target as { reference: string }[] | undefined;
    const targets = (targetList ?? []).map((target) => target.reference);
    expect(targets).toContain(`urn:uuid:receipt-${CASE_ID}`);
    expect(targets).toContain(`urn:uuid:${CASE_ID}`);
  });

  it("emits no SNOMED or LOINC coding anywhere", () => {
    const serialised = JSON.stringify(mapCaseToFhirResources(fullMappingInput())).toLowerCase();
    expect(serialised).not.toContain("snomed");
    expect(serialised).not.toContain("loinc");
  });

  it("wraps the mapping in a transaction bundle with resolvable PUT entries", () => {
    const bundle = toFhirTransactionBundle(fullMappingInput());
    expect(bundle.type).toBe("transaction");
    expect(bundle.entry.length).toBeGreaterThan(0);
    for (const entry of bundle.entry) {
      expect(entry.fullUrl).toBe(`urn:uuid:${entry.resource.id}`);
      expect(entry.request).toEqual({ method: "PUT", url: `${entry.resource.resourceType}/${entry.resource.id}` });
    }
  });
});

describe("InMemoryFhirStore", () => {
  it("creates, reads and stamps the write context into meta", async () => {
    const store = new InMemoryFhirStore();
    const [resource] = mapCaseToFhirResources(fullMappingInput());
    if (resource === undefined) throw new Error("missing resource");
    const stored = await store.create(resource, writeContext);
    expect(stored.versionId).toBe("1");
    expect(stored.lastUpdated).toBe(AT);
    expect(metaTags(stored.resource)).toContainEqual({
      system: "urn:sancho:pack-review-state",
      code: "machine_draft",
    });
    const read = await store.read("Patient", CASE_ID);
    expect(read?.resource.id).toBe(CASE_ID);
    expect(await store.read("Patient", "missing-id")).toBeNull();
  });

  it("stamps the exact pack id on a rehearsal-shaped written Observation", async () => {
    const store = new InMemoryFhirStore();
    const pack = hiLatnPackContext();
    const resources = mapCaseToFhirResources(fullMappingInput());
    for (const resource of resources) {
      await store.create(resource, writeContext);
    }
    const observations = await store.search({ resourceType: "Observation", patientId: CASE_ID });
    expect(observations.length).toBeGreaterThan(0);
    for (const observation of observations) {
      expect(metaTags(observation.resource)).toContainEqual({
        system: PACK_ID_TAG_SYSTEM,
        code: pack.packId,
      });
      expect(metaTags(observation.resource)).toContainEqual({
        system: "urn:sancho:pack-review-state",
        code: pack.packReviewState,
      });
    }
  });

  it("invents no pack id when the write context carries none", async () => {
    const store = new InMemoryFhirStore();
    const bareContext: FhirWriteContext = { actorId: "clinician-1", actorRole: "clinician", atISO: AT };
    const stored = await store.create({ resourceType: "Patient", id: CASE_ID }, bareContext);
    expect(metaTags(stored.resource).some((tag) => tag.system === PACK_ID_TAG_SYSTEM)).toBe(false);
    expect(
      metaTags(stored.resource).some((tag) => tag.system === "urn:sancho:pack-review-state"),
    ).toBe(false);
  });

  it("updates create new versions and never mutate history", async () => {
    const store = new InMemoryFhirStore();
    const [patient] = mapCaseToFhirResources(fullMappingInput());
    if (patient === undefined) throw new Error("missing resource");
    await store.create(patient, writeContext);
    const revised: FhirResource = {
      ...patient,
      identifier: [
        { system: "urn:sancho:pseudonymous-case", value: CASE_ID },
        { system: "urn:sancho:abha-number", value: "12-3456-7890" },
      ],
    };
    const updated = await store.update("Patient", CASE_ID, revised, { ...writeContext, atISO: "2026-12-05T11:00:00.000Z" });
    expect(updated.versionId).toBe("2");

    const history = await store.history("Patient", CASE_ID);
    expect(history.map((version) => version.versionId)).toEqual(["1", "2"]);
    expect(identifiersOf(history[0]?.resource)[1]?.value).toBe("");
    const v2 = await store.vread("Patient", CASE_ID, "2");
    expect(identifiersOf(v2?.resource)[1]?.value).toBe("12-3456-7890");

    // Mutating a returned copy must not alter stored history.
    const copy = history[1]?.resource as unknown as { identifier: { value: string }[] };
    const copySecond = copy.identifier[1];
    if (copySecond !== undefined) {
      copySecond.value = "tampered";
    }
    const reread = await store.vread("Patient", CASE_ID, "2");
    expect(identifiersOf(reread?.resource)[1]?.value).toBe("12-3456-7890");
  });

  it("refuses duplicate creates, missing updates, id mismatches and unknown history", async () => {
    const store = new InMemoryFhirStore();
    const [patient] = mapCaseToFhirResources(fullMappingInput());
    if (patient === undefined) throw new Error("missing resource");
    await store.create(patient, writeContext);
    await expect(store.create(patient, writeContext)).rejects.toThrowError(
      expect.objectContaining({ code: "already_exists" }),
    );
    await expect(store.update("Patient", "missing-id", { ...patient, id: "missing-id" }, writeContext)).rejects.toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    await expect(store.update("Patient", CASE_ID, { ...patient, id: "other-id" }, writeContext)).rejects.toThrow(
      expect.objectContaining({ code: "id_mismatch" }),
    );
    await expect(store.history("Patient", "missing-id")).rejects.toBeInstanceOf(FhirStoreError);
  });

  it("search actually filters: by ABHA number, by patient, and by encounter date range", async () => {
    const store = new InMemoryFhirStore();
    const resourcesA = mapCaseToFhirResources(fullMappingInput());
    const resourcesB = mapCaseToFhirResources({
      ...fullMappingInput(),
      record: hindiSpokenRecord({
        id: "88888888-8888-4888-8888-888888888888",
        createdAtISO: "2026-12-06T10:00:00.000Z",
        facts: [{ ...hindiSpokenRecord().facts[0], id: "99999999-9999-4999-8999-999999999999" }],
      }),
      abhaNumber: "98-7654-3210",
      consentArtefactRef: null,
      receiptRef: null,
      signOff: null,
      packContext: null,
    });
    for (const resource of resourcesA) {
      await store.create(resource, writeContext);
    }
    for (const resource of resourcesB) {
      await store.create(resource, writeContext);
    }

    const byAbha = await store.search({ resourceType: "Patient", abhaNumber: "98-7654-3210" });
    expect(byAbha.map((hit) => hit.resource.id)).toEqual(["88888888-8888-4888-8888-888888888888"]);
    expect(await store.search({ resourceType: "Patient", abhaNumber: "00-0000-0000" })).toEqual([]);

    const observationsForA = await store.search({ resourceType: "Observation", patientId: CASE_ID });
    expect(observationsForA).toHaveLength(2);
    const observationsForB = await store.search({ resourceType: "Observation", patientId: "88888888-8888-4888-8888-888888888888" });
    expect(observationsForB).toHaveLength(1);

    const encountersOnDay1 = await store.search({ resourceType: "Encounter", dateFrom: "2026-12-05", dateTo: "2026-12-05" });
    expect(encountersOnDay1.map((hit) => hit.resource.id)).toEqual([`encounter-${CASE_ID}`]);
    const encountersFromDay2 = await store.search({ resourceType: "Encounter", dateFrom: "2026-12-06" });
    expect(encountersFromDay2).toHaveLength(1);
    expect(await store.search({ resourceType: "Encounter", dateFrom: "2027-01-01" })).toEqual([]);
  });

  it("submits transactions atomically: one bad entry applies nothing", async () => {
    const store = new InMemoryFhirStore();
    const [patient] = mapCaseToFhirResources(fullMappingInput());
    if (patient === undefined) throw new Error("missing resource");
    await expect(
      store.submitTransaction(
        [
          { method: "create", resource: patient },
          { method: "update", resource: { resourceType: "Patient", id: "missing-id" } },
        ],
        writeContext,
      ),
    ).rejects.toThrowError(expect.objectContaining({ code: "not_found" }));
    expect(await store.read("Patient", CASE_ID)).toBeNull();

    const stored = await store.submitTransaction([{ method: "create", resource: patient }], writeContext);
    expect(stored[0]?.versionId).toBe("1");
    const bumped = await store.submitTransaction(
      [{ method: "update", resource: { ...patient } }],
      { ...writeContext, atISO: "2026-12-05T12:00:00.000Z" },
    );
    expect(bumped[0]?.versionId).toBe("2");
  });
});

describe("validateFhirResources", () => {
  it("flags a reference that does not resolve within the set", () => {
    const resources = mapCaseToFhirResources(fullMappingInput()).filter(
      (resource) => resource.resourceType !== "Patient",
    );
    const problems = validateFhirResources(resources);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.every((problem) => !problem.message.includes(CASE_ID))).toBe(true);
  });
});
