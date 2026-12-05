import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { SqliteFhirStore } from "../src/providers/sqlite-fhir-store.js";
import { join } from "node:path";
import { CLINIC_ORG, CLINIC_PASSWORD, CLINIC_SECRET, clinicFixture, post } from "./helpers/clinic.js";

const PATIENT = {
  resourceType: "Patient",
  id: "patient-api-1",
  identifier: [{ system: "urn:sancho:pseudonymous-case", value: "patient-api-1" }],
};

const OBSERVATION = {
  resourceType: "Observation",
  id: "observation-api-1",
  status: "preliminary",
  code: { text: "fever" },
  subject: { reference: "urn:uuid:patient-api-1" },
  effectiveDateTime: "2026-12-05T09:00:00.000Z",
  valueString: "teen din se bukhaar hai",
};

async function token(app: ReturnType<typeof createApp>): Promise<string> {
  const login = await app.request("/v1/clinic/login", post({ clinicianId: "dr-asha", password: CLINIC_PASSWORD }));
  expect(login.status).toBe(200);
  return `Bearer ${((await login.json()) as { token: string }).token}`;
}

function write(body: unknown, authorization: string): RequestInit {
  return post(body, { authorization });
}

describe("FHIR store over the API (M9 restart proof)", () => {
  it("creates, reads, updates and keeps history through the HTTP surface", async () => {
    const fixture = clinicFixture({ fhir: true });
    try {
      const bearer = await token(fixture.app);
      const created = await fixture.app.request("/v1/fhir/Observation", write(OBSERVATION, bearer));
      expect(created.status).toBe(201);
      const stored = (await created.json()) as { versionId: string; resource: { id: string } };
      expect(stored.versionId).toBe("1");
      expect(stored.resource.id).toBe("observation-api-1");

      const read = await fixture.app.request("/v1/fhir/Observation/observation-api-1", {
        headers: { authorization: bearer },
      });
      expect(read.status).toBe(200);

      const updated = await fixture.app.request("/v1/fhir/Observation/observation-api-1", {
        method: "PUT",
        headers: { "content-type": "application/json", authorization: bearer },
        body: JSON.stringify({ ...OBSERVATION, valueString: "3 din" }),
      });
      expect(updated.status).toBe(200);
      expect(((await updated.json()) as { versionId: string }).versionId).toBe("2");

      const history = await fixture.app.request("/v1/fhir/Observation/observation-api-1/_history", {
        headers: { authorization: bearer },
      });
      expect(history.status).toBe(200);
      expect(((await history.json()) as { items: { versionId: string }[] }).items.map((item) => item.versionId)).toEqual([
        "1",
        "2",
      ]);

      const createdAgain = await fixture.app.request("/v1/fhir/Observation", write(OBSERVATION, bearer));
      expect(createdAgain.status).toBe(409);
      const missing = await fixture.app.request("/v1/fhir/Observation/absent", {
        headers: { authorization: bearer },
      });
      expect(missing.status).toBe(404);
    } finally {
      fixture.close();
    }
  }, 20_000);

  it("finds records written before a restart with their history intact", async () => {
    const fixture = clinicFixture({ fhir: true });
    try {
      const bearer = await token(fixture.app);
      expect((await fixture.app.request("/v1/fhir/Patient", write(PATIENT, bearer))).status).toBe(201);
      expect((await fixture.app.request("/v1/fhir/Observation", write(OBSERVATION, bearer))).status).toBe(201);
      expect(
        (
          await fixture.app.request("/v1/fhir/Patient/patient-api-1", {
            method: "PUT",
            headers: { "content-type": "application/json", authorization: bearer },
            body: JSON.stringify({ ...PATIENT, name: [{ family: "Synthetic" }] }),
          })
        ).status,
      ).toBe(200);

      // Kill the first process: close the store the way a process exit does, then open a brand-new store and app
      // over the same box directory. Nothing is shared with the first instance.
      fixture.closeFhirStore();
      const restarted = new SqliteFhirStore(join(fixture.dir, "data", "fhir.db"));
      const app = createApp(
        { demoMode: true, jwtSecret: CLINIC_SECRET, jwtIssuer: "sancho-local", clinic: fixture.runtime },
        { store: fixture.store, fhirStore: restarted },
      );
      try {
        const search = await app.request("/v1/fhir?patient=patient-api-1", {
          headers: { authorization: bearer },
        });
        expect(search.status).toBe(200);
        const items = ((await search.json()) as { items: { resource: { resourceType: string; id: string } }[] }).items;
        expect(items.map((item) => `${item.resource.resourceType}/${item.resource.id}`)).toEqual([
          "Observation/observation-api-1",
          "Patient/patient-api-1",
        ]);
        const history = await app.request("/v1/fhir/Patient/patient-api-1/_history", {
          headers: { authorization: bearer },
        });
        expect(((await history.json()) as { items: { versionId: string }[] }).items.map((item) => item.versionId)).toEqual([
          "1",
          "2",
        ]);
        expect(restarted.integrityCheck()).toBe("ok");
      } finally {
        restarted.close();
      }
    } finally {
      fixture.close();
    }
  }, 20_000);

  it("is clinician-only and is not mounted without a durable store", async () => {
    const fixture = clinicFixture({ fhir: true });
    const withoutStore = clinicFixture();
    try {
      const patientToken = `Bearer ${signJwtForTests({
        secret: CLINIC_SECRET,
        issuer: "sancho-local",
        organizationId: CLINIC_ORG,
        roles: ["patient"],
      })}`;
      const denied = await fixture.app.request("/v1/fhir?patient=patient-api-1", {
        headers: { authorization: patientToken },
      });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ error: { code: "tenant_access_denied" } });

      const anonymous = await fixture.app.request("/v1/fhir?patient=patient-api-1");
      expect(anonymous.status).not.toBe(200);

      const unmounted = await withoutStore.app.request("/v1/fhir?patient=patient-api-1");
      expect(unmounted.status).toBe(404);
    } finally {
      fixture.close();
      withoutStore.close();
    }
  }, 20_000);
});
