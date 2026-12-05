import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PACK_ID_TAG_SYSTEM, type FhirResource, type FhirWriteContext } from "@sancho/core";
import { createFhirStoreFromEnv } from "../src/providers/fhir-store.js";
import { SqliteFhirStore } from "../src/providers/sqlite-fhir-store.js";

const AT = "2026-12-05T09:00:00.000Z";
const AT_LATER = "2026-12-05T18:30:00.000Z";

const context: FhirWriteContext = {
  actorId: "fixture-asr",
  actorRole: "system",
  atISO: AT,
  sessionId: "day-2026-12-05-opd",
  packId: "hi-Latn",
  packReviewState: "machine_draft",
};

const patient: FhirResource = {
  resourceType: "Patient",
  id: "patient-1",
  identifier: [{ system: "urn:sancho:pseudonymous-case", value: "patient-1" }],
};

const observation: FhirResource = {
  resourceType: "Observation",
  id: "observation-1",
  status: "preliminary",
  code: { text: "fever" },
  subject: { reference: "urn:uuid:patient-1" },
  effectiveDateTime: AT,
  valueString: "teen din se bukhaar hai",
};

function temporaryDirectory(): string {
  return mkdtempSync(join(tmpdir(), "sancho-fhir-"));
}

function tagsOf(resource: FhirResource): { system: string; code: string }[] {
  const meta = resource.meta as { tag?: { system: string; code: string }[] } | undefined;
  return meta?.tag ?? [];
}

describe("SqliteFhirStore (sancho-M8, finding F3)", () => {
  it("keeps records and versions across a close and reopen", async () => {
    const directory = temporaryDirectory();
    const database = join(directory, "data", "fhir.db");
    try {
      const store = new SqliteFhirStore(database);
      await store.create(patient, context);
      await store.create(observation, context);
      const updated = await store.update(
        "Patient",
        "patient-1",
        { ...patient, name: [{ family: "Synthetic" }] },
        { ...context, atISO: AT_LATER },
      );
      expect(updated.versionId).toBe("2");
      expect((await store.history("Patient", "patient-1")).map((entry) => entry.versionId)).toEqual(["1", "2"]);
      expect(tagsOf((await store.read("Observation", "observation-1"))!.resource)).toContainEqual({
        system: PACK_ID_TAG_SYSTEM,
        code: "hi-Latn",
      });
      store.close();

      const reopened = new SqliteFhirStore(database);
      try {
        const found = await reopened.search({ patientId: "patient-1" });
        expect(found.map((entry) => `${entry.resource.resourceType}/${entry.resource.id}`)).toEqual([
          "Observation/observation-1",
          "Patient/patient-1",
        ]);
        const history = await reopened.history("Patient", "patient-1");
        expect(history.map((entry) => entry.versionId)).toEqual(["1", "2"]);
        expect(history[0]?.resource.name).toBeUndefined();
        expect((await reopened.vread("Patient", "patient-1", "2"))?.resource.name).toEqual([{ family: "Synthetic" }]);
        expect(await reopened.search({ resourceType: "Encounter" })).toEqual([]);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it("refuses to open a corrupt database instead of serving partial data", () => {
    const directory = temporaryDirectory();
    const database = join(directory, "fhir.db");
    try {
      writeFileSync(database, "this is not a SQLite database at all");
      expect(() => new SqliteFhirStore(database)).toThrowError(
        expect.objectContaining({ code: "store_corrupt" }),
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("is selected for the box only when no HTTP server is configured", () => {
    const directory = temporaryDirectory();
    try {
      const selected = createFhirStoreFromEnv({}, { clinicDatabasePath: join(directory, "fhir.db") });
      expect(selected?.storeId).toBe("sqlite");
      (selected as SqliteFhirStore).close();
      expect(createFhirStoreFromEnv({}, {})).toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("applies transactions whole or not at all", async () => {
    const directory = temporaryDirectory();
    try {
      const store = new SqliteFhirStore(join(directory, "fhir.db"));
      try {
        await expect(
          store.submitTransaction(
            [
              { method: "create", resource: patient },
              { method: "update", resource: { resourceType: "Patient", id: "missing" } },
            ],
            context,
          ),
        ).rejects.toThrowError(expect.objectContaining({ code: "not_found" }));
        expect(await store.search({})).toEqual([]);
      } finally {
        store.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
