import { createCaseId, type TenantRole } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

// Every value here is synthetic. No real patient data is used.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const PATIENT_A = "patient-a";
const PATIENT_B = "patient-b";

function headers(
  subjectId: string,
  roles: readonly TenantRole[] = ["patient"],
  organizationId = "org-a",
): HeadersInit {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId, subjectId, roles })}`,
  };
}

function setup(store = new MemoryCaseStore()) {
  return {
    store,
    app: createApp({ demoMode: false, jwtSecret: SECRET }, { store }),
  };
}

async function createAs(app: ReturnType<typeof createApp>, subjectId: string, minute: string) {
  const record = makeSyntheticCase();
  record.createdAtISO = minute;
  const response = await app.request("/v1/cases", {
    method: "POST",
    headers: headers(subjectId),
    body: JSON.stringify(record),
  });
  expect(response.status).toBe(201);
  return record;
}

describe("subject-level case isolation (live mode)", () => {
  it("scopes patient list, read and FHIR export to the creating subject only", async () => {
    const { app } = setup();
    const own = await createAs(app, PATIENT_A, "2026-11-18T10:00:00.000Z");
    const foreign = await createAs(app, PATIENT_B, "2026-11-18T10:01:00.000Z");

    const listA = await (await app.request("/v1/cases", { headers: headers(PATIENT_A) })).json();
    expect(listA.items.map((item: { id: string }) => item.id)).toEqual([own.id]);
    const listB = await (await app.request("/v1/cases", { headers: headers(PATIENT_B) })).json();
    expect(listB.items.map((item: { id: string }) => item.id)).toEqual([foreign.id]);

    expect((await app.request(`/v1/cases/${own.id}`, { headers: headers(PATIENT_A) })).status).toBe(200);
    expect((await app.request(`/v1/cases/${own.id}/fhir`, { headers: headers(PATIENT_A) })).status).toBe(200);

    const foreignRead = await app.request(`/v1/cases/${own.id}`, { headers: headers(PATIENT_B) });
    const missingRead = await app.request(`/v1/cases/${createCaseId()}`, { headers: headers(PATIENT_B) });
    expect(foreignRead.status).toBe(404);
    expect(await foreignRead.text()).toBe(await missingRead.text());

    const foreignExport = await app.request(`/v1/cases/${own.id}/fhir`, { headers: headers(PATIENT_B) });
    expect(foreignExport.status).toBe(404);
    expect(await foreignExport.text()).not.toContain(own.id);
  });

  it("denies a subject-scoped caller deletes and upserts over another subject's case", async () => {
    const { app } = setup();
    const own = await createAs(app, PATIENT_A, "2026-11-18T10:00:00.000Z");

    expect(
      (await app.request(`/v1/cases/${own.id}`, { method: "DELETE", headers: headers(PATIENT_B) })).status,
    ).toBe(404);

    const overwrite = await app.request("/v1/cases", {
      method: "POST",
      headers: headers(PATIENT_B),
      body: JSON.stringify({ ...own, transcriptEnglish: "Synthetic tamper" }),
    });
    expect(overwrite.status).toBe(404);

    const stored = await (await app.request(`/v1/cases/${own.id}`, { headers: headers(PATIENT_A) })).json();
    expect(stored.transcriptEnglish).toBeUndefined();
    expect((await app.request(`/v1/cases/${own.id}`, { headers: headers(PATIENT_A) })).status).toBe(200);
  });

  it("scopes caregiver reads to the creating subject too", async () => {
    const { app } = setup();
    const own = await createAs(app, PATIENT_A, "2026-11-18T10:00:00.000Z");

    const caregiver = await app.request(`/v1/cases/${own.id}`, {
      headers: headers("caregiver-b", ["caregiver"]),
    });
    expect(caregiver.status).toBe(404);
    const list = await (await app.request("/v1/cases", { headers: headers("caregiver-b", ["caregiver"]) })).json();
    expect(list.items).toEqual([]);
  });

  it("keeps clinician and org_admin tenant-wide, without rebinding the case to them", async () => {
    const { app } = setup();
    const own = await createAs(app, PATIENT_A, "2026-11-18T10:00:00.000Z");
    const foreign = await createAs(app, PATIENT_B, "2026-11-18T10:01:00.000Z");

    for (const [subjectId, roles] of [
      ["clinician-1", ["clinician"]],
      ["admin-1", ["org_admin"]],
    ] as const) {
      const list = await (await app.request("/v1/cases", { headers: headers(subjectId, roles) })).json();
      expect(list.items.map((item: { id: string }) => item.id).sort()).toEqual([foreign.id, own.id].sort());
      expect((await app.request(`/v1/cases/${own.id}`, { headers: headers(subjectId, roles) })).status).toBe(200);
      expect((await app.request(`/v1/cases/${own.id}/fhir`, { headers: headers(subjectId, roles) })).status).toBe(200);
    }

    // A clinician upsert updates the case but the creating subject keeps ownership of reads.
    const clinicianUpdate = await app.request("/v1/cases", {
      method: "POST",
      headers: headers("clinician-1", ["clinician"]),
      body: JSON.stringify({ ...own, transcriptEnglish: "Synthetic clinician note" }),
    });
    expect(clinicianUpdate.status).toBe(200);
    expect((await app.request(`/v1/cases/${own.id}`, { headers: headers(PATIENT_A) })).status).toBe(200);
    expect((await app.request(`/v1/cases/${own.id}`, { headers: headers(PATIENT_B) })).status).toBe(404);
  });

  it("fails closed in live mode for legacy cases written without a subject binding", async () => {
    const { app, store } = setup();
    const legacy = makeSyntheticCase();
    await store.upsert(legacy, "org-a");

    expect((await app.request(`/v1/cases/${legacy.id}`, { headers: headers(PATIENT_A) })).status).toBe(404);
    expect((await app.request(`/v1/cases/${legacy.id}/fhir`, { headers: headers(PATIENT_A) })).status).toBe(404);
    const list = await (await app.request("/v1/cases", { headers: headers(PATIENT_A) })).json();
    expect(list.items).toEqual([]);

    // A patient cannot claim the unbound case by upserting over it either.
    const claim = await app.request("/v1/cases", {
      method: "POST",
      headers: headers(PATIENT_A),
      body: JSON.stringify({ ...legacy, transcriptEnglish: "Synthetic claim" }),
    });
    expect(claim.status).toBe(404);

    // The tenant queue (clinician) still sees the legacy case, unchanged.
    expect(
      (await app.request(`/v1/cases/${legacy.id}`, { headers: headers("clinician-1", ["clinician"]) })).status,
    ).toBe(200);
    const stored = await store.get(legacy.id);
    expect(stored?.transcriptEnglish).toBeUndefined();
  });

  it("keeps unbound demo-seed cases accessible in demo mode only", async () => {
    const store = new MemoryCaseStore();
    const legacy = makeSyntheticCase();
    await store.upsert(legacy);
    const live = createApp({ demoMode: false, jwtSecret: SECRET }, { store });
    const demo = createApp({ demoMode: true }, { store });

    expect((await live.request(`/v1/cases/${legacy.id}`, { headers: headers(PATIENT_A) })).status).toBe(404);
    expect((await demo.request(`/v1/cases/${legacy.id}`)).status).toBe(200);
    const demoList = await (await demo.request("/v1/cases")).json();
    expect(demoList.items.map((item: { id: string }) => item.id)).toEqual([legacy.id]);
  });

  it("rejects client-supplied subject binding fields instead of trusting them", async () => {
    const { app } = setup();
    const record = makeSyntheticCase();
    for (const field of ["subjectId", "ownerSubjectId"] as const) {
      const response = await app.request("/v1/cases", {
        method: "POST",
        headers: headers(PATIENT_A),
        body: JSON.stringify({ ...record, [field]: PATIENT_B }),
      });
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error.code).toBe("invalid_request");
      // The strict CaseRecord schema rejects unknown keys; zod reports them at the body path.
      expect(body.error.fields).toEqual(["body"]);
    }
    expect(
      (await app.request(`/v1/cases/${record.id}`, { headers: headers("clinician-1", ["clinician"]) })).status,
    ).toBe(404);
  });

  it("leaves the demo flow unchanged: create, list, read and export all work without a token", async () => {
    const app = createApp({ demoMode: true }, { store: new MemoryCaseStore() });
    const record = makeSyntheticCase();
    expect(
      (await app.request("/v1/cases", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(record) })).status,
    ).toBe(201);
    expect((await app.request(`/v1/cases/${record.id}`)).status).toBe(200);
    expect((await app.request(`/v1/cases/${record.id}/fhir`)).status).toBe(200);
    const list = await (await app.request("/v1/cases")).json();
    expect(list.items.map((item: { id: string }) => item.id)).toEqual([record.id]);
  });
});
