import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createCaseId, type TenantRole } from "@sancho/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, resolveDeletionRequestStore } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import {
  JsonFileDeletionRequestStore,
  MemoryDeletionRequestStore,
  pseudonymisedSubjectRef,
} from "../src/store/deletion-store.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

// Every value is synthetic. No real patient data is used.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const T0 = "2026-12-12T00:00:00.000Z";
const DEMO_ORG = "demo-synthetic-tenant";
const RAW_SUBJECT = "synthetic-raw-subject-id";

interface DeletionBody {
  readonly id: string;
  readonly deletionId: string;
  readonly organizationId: string;
  readonly caseId: string;
  readonly subjectRef: string;
  readonly state: string;
  readonly requestedAtISO: string;
  readonly deadlineAtISO: string;
  readonly backupExpiresAtISO: string;
  readonly verifiedByRef?: string;
  readonly reasonCode: string;
}

function fixedClockDeletionStore() {
  return new MemoryDeletionRequestStore({ now: () => new Date(T0) });
}

function postJson(body: unknown, headers: HeadersInit = {}): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}

describe("deletion-request routes in demo mode", () => {
  it("creates a requested register entry (201) with the 72h/30d clock and leaves the case untouched", async () => {
    const caseStore = new MemoryCaseStore();
    const record = makeSyntheticCase();
    await caseStore.upsert(record);
    const deletionStore = fixedClockDeletionStore();
    const app = createApp({ demoMode: true }, { store: caseStore, deletionStore });

    const response = await app.request(
      `/v1/cases/${record.id}/deletion-requests`,
      postJson({
        subjectRef: pseudonymisedSubjectRef(RAW_SUBJECT),
        reasonCode: "subject_request",
      }),
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as DeletionBody;
    expect(body.state).toBe("requested");
    expect(body.deletionId).toBe(body.id);
    expect(body.caseId).toBe(record.id);
    expect(body.organizationId).toBe(DEMO_ORG);
    expect(body.requestedAtISO).toBe(T0);
    expect(body.deadlineAtISO).toBe("2026-12-15T00:00:00.000Z");
    expect(body.backupExpiresAtISO).toBe("2027-01-11T00:00:00.000Z");
    expect(JSON.stringify(body)).not.toContain(RAW_SUBJECT);
    // Register-first, no purge: the case is still fully readable.
    expect((await app.request(`/v1/cases/${record.id}`)).status).toBe(200);
    expect(await caseStore.get(record.id)).toBeDefined();
  });

  it("replays idempotently: a duplicate POST returns the first record (200) and the list stays at one", async () => {
    const caseStore = new MemoryCaseStore();
    const record = makeSyntheticCase();
    await caseStore.upsert(record);
    const deletionStore = fixedClockDeletionStore();
    const app = createApp({ demoMode: true }, { store: caseStore, deletionStore });
    const url = `/v1/cases/${record.id}/deletion-requests`;

    const first = (await (await app.request(url, postJson({}))).json()) as DeletionBody;
    const duplicateResponse = await app.request(
      url,
      postJson({ subjectRef: pseudonymisedSubjectRef("synthetic-other-subject"), reasonCode: "consent_withdrawn" }),
    );
    expect(duplicateResponse.status).toBe(200);
    const duplicate = (await duplicateResponse.json()) as DeletionBody;
    expect(duplicate.id).toBe(first.id);
    expect(duplicate.subjectRef).toBe(first.subjectRef);
    expect(duplicate.reasonCode).toBe(first.reasonCode);

    const list = (await (await app.request(url)).json()) as { items: DeletionBody[] };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]?.id).toBe(first.id);
  });

  it("hashes a raw subjectId at the boundary and defaults reasonCode to subject_request", async () => {
    const caseStore = new MemoryCaseStore();
    const record = makeSyntheticCase();
    await caseStore.upsert(record);
    const app = createApp({ demoMode: true }, { store: caseStore, deletionStore: fixedClockDeletionStore() });

    const response = await app.request(
      `/v1/cases/${record.id}/deletion-requests`,
      postJson({ subjectId: RAW_SUBJECT }),
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as DeletionBody;
    expect(body.subjectRef).toBe(pseudonymisedSubjectRef(RAW_SUBJECT));
    expect(body.reasonCode).toBe("subject_request");
    expect(JSON.stringify(body)).not.toContain(RAW_SUBJECT);
  });

  it("refuses a raw subjectRef, a body organizationId, and a malformed duplicate even when an entry exists", async () => {
    const caseStore = new MemoryCaseStore();
    const record = makeSyntheticCase();
    await caseStore.upsert(record);
    const deletionStore = fixedClockDeletionStore();
    const app = createApp({ demoMode: true }, { store: caseStore, deletionStore });
    const url = `/v1/cases/${record.id}/deletion-requests`;
    await app.request(url, postJson({}));

    const raw = await app.request(url, postJson({ subjectRef: RAW_SUBJECT }));
    expect(raw.status).toBe(400);
    expect(await raw.json()).toMatchObject({ error: { code: "invalid_request", fields: ["subjectRef"] } });

    const spoofedOrg = await app.request(url, postJson({ organizationId: "org-b" }));
    expect(spoofedOrg.status).toBe(400);

    expect(await deletionStore.listForTenant(DEMO_ORG)).toHaveLength(1);
  });

  it("serves detail and tenant lists on the nested, deletion-requests and deletions paths", async () => {
    const caseStore = new MemoryCaseStore();
    const record = makeSyntheticCase();
    const other = makeSyntheticCase();
    await caseStore.upsert(record);
    await caseStore.upsert(other);
    const app = createApp({ demoMode: true }, { store: caseStore, deletionStore: fixedClockDeletionStore() });

    const created = (await (
      await app.request(`/v1/cases/${record.id}/deletion-requests`, postJson({}))
    ).json()) as DeletionBody;
    await app.request(`/v1/cases/${other.id}/deletion-requests`, postJson({}));

    for (const path of [
      `/v1/cases/${record.id}/deletion-requests/${created.id}`,
      `/v1/deletion-requests/${created.id}`,
      `/v1/deletions/${created.id}`,
    ]) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(((await response.json()) as DeletionBody).id).toBe(created.id);
    }

    // A detail id that belongs to a different case is not found under this case.
    expect((await app.request(`/v1/cases/${other.id}/deletion-requests/${created.id}`)).status).toBe(404);

    for (const path of ["/v1/deletion-requests", "/v1/deletions"]) {
      const list = (await (await app.request(path)).json()) as { items: DeletionBody[] };
      expect(list.items).toHaveLength(2);
      const filtered = (await (await app.request(`${path}?state=requested`)).json()) as { items: DeletionBody[] };
      expect(filtered.items).toHaveLength(2);
      const none = (await (await app.request(`${path}?state=purged`)).json()) as { items: DeletionBody[] };
      expect(none.items).toEqual([]);
      expect((await app.request(`${path}?state=bogus`)).status).toBe(400);
    }
  });

  it("verifies requested -> verified once; a second verify is an illegal transition (409)", async () => {
    const caseStore = new MemoryCaseStore();
    const record = makeSyntheticCase();
    await caseStore.upsert(record);
    const deletionStore = fixedClockDeletionStore();
    const app = createApp({ demoMode: true }, { store: caseStore, deletionStore });
    const created = (await (
      await app.request(`/v1/cases/${record.id}/deletion-requests`, postJson({}))
    ).json()) as DeletionBody;

    // No verifiedByRef in the body: the verifier is the authenticated subject, hashed at the boundary.
    const verified = await app.request(
      `/v1/cases/${record.id}/deletion-requests/${created.id}/verify`,
      postJson({}),
    );
    expect(verified.status).toBe(200);
    const verifiedBody = (await verified.json()) as DeletionBody;
    expect(verifiedBody.state).toBe("verified");
    expect(verifiedBody.verifiedByRef).toBe(pseudonymisedSubjectRef("demo-synthetic-subject"));

    const again = await app.request(
      `/v1/cases/${record.id}/deletion-requests/${created.id}/verify`,
      postJson({}),
    );
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: { code: "conflict", fields: ["state"] } });
    expect((await deletionStore.get(DEMO_ORG, created.id))?.state).toBe("verified");
    // Still no purge: verifying the register entry did not delete the case.
    expect(await caseStore.get(record.id)).toBeDefined();
  });

  it("refuses verify from terminal states seeded directly in the register (illegal transitions)", async () => {
    const caseStore = new MemoryCaseStore();
    const record = makeSyntheticCase();
    await caseStore.upsert(record);
    const deletionStore = fixedClockDeletionStore();
    const rejected = await deletionStore.create({
      organizationId: DEMO_ORG,
      caseId: record.id,
      subjectRef: pseudonymisedSubjectRef(RAW_SUBJECT),
      reasonCode: "subject_request",
      requestedAtISO: T0,
    });
    await deletionStore.reject(DEMO_ORG, rejected.id, { atISO: T0 });
    const app = createApp({ demoMode: true }, { store: caseStore, deletionStore });

    const response = await app.request(`/v1/deletions/${rejected.id}/verify`, postJson({}));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "conflict", fields: ["state"] } });
  });

  it("answers 404 for an unknown case and 400 for malformed ids", async () => {
    const app = createApp(
      { demoMode: true },
      { store: new MemoryCaseStore(), deletionStore: fixedClockDeletionStore() },
    );
    const missing = await app.request(`/v1/cases/${createCaseId()}/deletion-requests`, postJson({}));
    expect(missing.status).toBe(404);
    expect((await app.request("/v1/cases/not-a-uuid/deletion-requests", postJson({}))).status).toBe(400);
    expect((await app.request("/v1/deletions/not-a-uuid")).status).toBe(400);
    expect((await app.request(`/v1/deletions/${createCaseId()}`)).status).toBe(404);
  });
});

describe("deletion-request routes with verified tenant JWTs", () => {
  function setup() {
    const caseStore = new MemoryCaseStore();
    const record = makeSyntheticCase();
    const deletionStore = fixedClockDeletionStore();
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET },
      { store: caseStore, deletionStore },
    );
    return { app, caseStore, deletionStore, record };
  }

  function headers(organizationId: string, roles: readonly TenantRole[] = ["patient"]): HeadersInit {
    return {
      authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId, roles })}`,
    };
  }

  function postWith(body: unknown, organizationId: string, roles?: readonly TenantRole[]): RequestInit {
    return postJson(body, headers(organizationId, roles));
  }

  it("creates for the owning tenant and answers 404 (no oracle) to every cross-tenant call", async () => {
    const { app, caseStore, deletionStore, record } = setup();
    await caseStore.upsert(record, "org-a");
    const url = `/v1/cases/${record.id}/deletion-requests`;

    const created = await app.request(url, postWith({}, "org-a"));
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as DeletionBody;
    expect(createdBody.organizationId).toBe("org-a");

    for (const attempt of [
      () => app.request(url, postWith({}, "org-b")),
      () => app.request(url, { headers: headers("org-b") }),
      () => app.request(`/v1/cases/${record.id}/deletion-requests/${createdBody.id}`, { headers: headers("org-b") }),
      () => app.request(`/v1/deletions/${createdBody.id}`, { headers: headers("org-b") }),
      () => app.request(`/v1/deletion-requests/${createdBody.id}`, { headers: headers("org-b") }),
      () =>
        app.request(`/v1/deletions/${createdBody.id}/verify`, postWith({}, "org-b")),
      () =>
        app.request(
          `/v1/cases/${record.id}/deletion-requests/${createdBody.id}/verify`,
          postWith({}, "org-b"),
        ),
    ]) {
      const response = await attempt();
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
    }

    // Nothing was created or changed for the other tenant, and the entry is untouched.
    expect(await deletionStore.listForTenant("org-b")).toEqual([]);
    expect((await deletionStore.get("org-a", createdBody.id))?.state).toBe("requested");
    const listB = await app.request("/v1/deletions", { headers: headers("org-b") });
    expect(listB.status).toBe(200);
    expect(await listB.json()).toEqual({ items: [] });
  });

  it("denies a same-tenant caller without the delete role (403) and a missing token (401)", async () => {
    const { app, caseStore, record } = setup();
    await caseStore.upsert(record, "org-a");
    const url = `/v1/cases/${record.id}/deletion-requests`;

    const readonly = await app.request(url, postWith({}, "org-a", ["support_readonly"]));
    expect(readonly.status).toBe(403);
    expect(await readonly.json()).toMatchObject({ error: { code: "tenant_access_denied" } });

    expect((await app.request(url, postJson({}))).status).toBe(401);
    expect((await app.request(`/v1/cases/${record.id}/deletion-requests`, postWith({}, "org-a"))).status).toBe(
      201,
    );
  });

  it("verifies through the top-level alias and keeps the existing DELETE case behaviour unchanged", async () => {
    const { app, caseStore, record } = setup();
    // P0-1: bind the case to the deleting patient subject (unbound cases 404 for subject-scoped callers).
    await caseStore.upsert(record, "org-a", "synthetic-subject");
    const url = `/v1/cases/${record.id}/deletion-requests`;
    const created = (await (await app.request(url, postWith({}, "org-a"))).json()) as DeletionBody;

    const verified = await app.request(
      `/v1/deletion-requests/${created.id}/verify`,
      postWith({ verifiedById: "synthetic-verifier-id" }, "org-a"),
    );
    expect(verified.status).toBe(200);
    const verifiedBody = (await verified.json()) as DeletionBody;
    expect(verifiedBody.state).toBe("verified");
    expect(verifiedBody.verifiedByRef).toBe(pseudonymisedSubjectRef("synthetic-verifier-id"));
    expect(JSON.stringify(verifiedBody)).not.toContain("synthetic-verifier-id");

    // The pre-existing case DELETE route is untouched: cross-tenant is still 403 there, same-tenant still 204.
    expect(
      (await app.request(`/v1/cases/${record.id}`, { method: "DELETE", headers: headers("org-b") })).status,
    ).toBe(403);
    expect(
      (await app.request(`/v1/cases/${record.id}`, { method: "DELETE", headers: headers("org-a") })).status,
    ).toBe(204);
    expect(await caseStore.get(record.id)).toBeUndefined();
  });
});

describe("deletion register wiring", () => {
  let folder = "";

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "vc-api-deletion-routes-"));
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("persists through deletionStoreFile and stays idempotent after a restart with a fresh app", async () => {
    const file = pathToFileURL(join(folder, "deletion-requests.json"));
    const record = makeSyntheticCase();

    const firstStore = new MemoryCaseStore();
    await firstStore.upsert(record);
    const firstApp = createApp(
      { demoMode: true },
      { store: firstStore, deletionStoreFile: file },
    );
    const created = await firstApp.request(`/v1/cases/${record.id}/deletion-requests`, postJson({}));
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as DeletionBody;

    const text = await readFile(join(folder, "deletion-requests.json"), "utf8");
    expect(text).toContain(createdBody.id);
    expect(text).not.toContain(RAW_SUBJECT);

    const secondStore = new MemoryCaseStore();
    await secondStore.upsert(record);
    const secondApp = createApp(
      { demoMode: true },
      { store: secondStore, deletionStore: new JsonFileDeletionRequestStore(file) },
    );
    const detail = await secondApp.request(`/v1/deletions/${createdBody.id}`);
    expect(detail.status).toBe(200);
    const replay = await secondApp.request(`/v1/cases/${record.id}/deletion-requests`, postJson({}));
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as DeletionBody).id).toBe(createdBody.id);
  });

  it("defaults to a memory register and refuses store-plus-file together", () => {
    const resolved = resolveDeletionRequestStore({});
    expect(resolved).toBeInstanceOf(MemoryDeletionRequestStore);
    expect(() =>
      resolveDeletionRequestStore({
        deletionStore: new MemoryDeletionRequestStore(),
        deletionStoreFile: pathToFileURL(join(folder, "elsewhere.json")),
      }),
    ).toThrow(/not both/);
  });
});
