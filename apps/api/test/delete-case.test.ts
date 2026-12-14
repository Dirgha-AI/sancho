import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createCaseId, createConsentId, type CaseRecord } from "@sancho/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JsonFileCaseStore, MemoryCaseStore, type CaseStore } from "../src/store/case-store.js";

// Every value is synthetic. No real patient data is used.
const at = "2026-11-18T10:00:00.000Z";
const MARKER = "SYNTHETIC-MARKER-PROVENANCE";

function caseWithConsent(consentId: string, id: string = createCaseId()): CaseRecord {
  return {
    id,
    createdAtISO: at,
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [{ id: consentId, kind: "cloud_processing", granted: true, recordedAtISO: at, language: "en" }],
    answers: [],
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  };
}

/** One stored case with one provenance entry. The provenance records the synthetic marker as its model name. */
async function seedCase(store: CaseStore): Promise<{ record: CaseRecord; consentId: string }> {
  const consentId = createConsentId();
  const record = caseWithConsent(consentId);
  await store.upsert(record);
  await store.appendProvenance(record.id, {
    provider: "demo-fixture",
    model: MARKER,
    language: "en",
    consentId,
    timestamp: at,
    retentionNote: "Synthetic demo data, not retained.",
  });
  return { record, consentId };
}

async function assertDeletedEverywhere(store: CaseStore, record: CaseRecord): Promise<void> {
  expect(await store.get(record.id)).toBeUndefined();
  await expect(store.provenanceFor(record.id)).rejects.toMatchObject({ code: "not_found" });
  expect(await store.hasCloudConsent(record.consents[0]?.id ?? "")).toBe(false);
}

describe("DELETE /v1/cases/:id with the memory store", () => {
  it("removes the case and its provenance, so a later read returns 404", async () => {
    const store = new MemoryCaseStore();
    const { record } = await seedCase(store);
    const app = createApp({ demoMode: true }, { store });

    const response = await app.request(`/v1/cases/${record.id}`, { method: "DELETE" });

    expect(response.status).toBe(204);
    expect((await app.request(`/v1/cases/${record.id}`)).status).toBe(404);
    await assertDeletedEverywhere(store, record);
  });

  it("answers 404 for a case that is not stored, and 400 for a path ID that is not a UUID", async () => {
    const app = createApp({ demoMode: true }, { store: new MemoryCaseStore() });

    const missing = await app.request(`/v1/cases/${createCaseId()}`, { method: "DELETE" });
    expect(missing.status).toBe(404);

    const malformed = await app.request("/v1/cases/not-a-uuid", { method: "DELETE" });
    expect(malformed.status).toBe(400);
  });

  it("leaves other cases and their provenance in place", async () => {
    const store = new MemoryCaseStore();
    const kept = await seedCase(store);
    const removed = await seedCase(store);
    const app = createApp({ demoMode: true }, { store });

    await app.request(`/v1/cases/${removed.record.id}`, { method: "DELETE" });

    expect(await store.get(kept.record.id)).toBeDefined();
    expect(await store.provenanceFor(kept.record.id)).toHaveLength(1);
  });
});

describe("DELETE /v1/cases/:id with the JSON file store", () => {
  let folder = "";

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "vc-api-delete-"));
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("removes the case from the file, so no provenance is left after a restart", async () => {
    const file = pathToFileURL(join(folder, "delete-cases.json"));
    const store = new JsonFileCaseStore(file);
    const { record, consentId } = await seedCase(store);
    const app = createApp({ demoMode: true }, { store });

    const response = await app.request(`/v1/cases/${record.id}`, { method: "DELETE" });
    expect(response.status).toBe(204);

    // X13: DELETE now purges through the deletion register, so the file keeps only the minimal
    // tombstone stub (which carries the retired case id as its routing key) — the consent id,
    // the provenance marker and every other shredded reference are gone for good.
    const text = await readFile(join(folder, "delete-cases.json"), "utf8");
    expect(text).toContain('"tombstone"');
    expect(text).toContain(record.id);
    expect(text).not.toContain(consentId);
    expect(text).not.toContain(MARKER);

    const restarted = new JsonFileCaseStore(file);
    await assertDeletedEverywhere(restarted, record);
    expect((await restarted.tombstoneFor?.(record.id))?.deletionId).toBeDefined();
  });
});
