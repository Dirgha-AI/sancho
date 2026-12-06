import { createCaseId, type TenantRole } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { InMemoryScimUserDirectory } from "../src/routes/scim.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

const SECRET = "synthetic-jwt-secret-0123456789abcdef";

function token(
  organizationId = "org-a",
  roles: readonly TenantRole[] = ["patient"],
  overrides: Omit<Parameters<typeof signJwtForTests>[0], "secret"> = {},
): string {
  return signJwtForTests({ secret: SECRET, organizationId, roles, ...overrides });
}

function headers(organizationId = "org-a", roles = "patient"): HeadersInit {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${token(organizationId, roles.split(",") as TenantRole[])}`,
  };
}

function setup() {
  const store = new MemoryCaseStore();
  const app = createApp(
    { demoMode: false, jwtSecret: SECRET },
    { store },
  );
  return { app, store };
}

describe("E09 JWT authentication and tenant isolation", () => {
  it("rejects a missing token and unverified raw tenant headers with 401", async () => {
    const { app } = setup();
    for (const requestHeaders of [
      undefined,
      {
        "X-Organization-Id": "org-a",
        "X-Subject-Id": "synthetic-subject",
        "X-Tenant-Roles": "patient",
      },
    ]) {
      const response = await app.request("/v1/cases", { headers: requestHeaders });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(
        expect.objectContaining({ error: expect.objectContaining({ code: "unauthenticated" }) }),
      );
    }
  });

  it("rejects malformed, expired, wrong-issuer and invalid-signature tokens with 401", async () => {
    const { app } = setup();
    const valid = token();
    const invalidSignature = `${valid.slice(0, -1)}${valid.endsWith("A") ? "B" : "A"}`;
    const tokens = [
      "not-a-jwt",
      token("org-a", ["patient"], { expiresAt: Math.floor(Date.now() / 1000) - 60 }),
      token("org-a", ["patient"], { issuer: "another-issuer" }),
      invalidSignature,
    ];
    for (const value of tokens) {
      const response = await app.request("/v1/cases", { headers: { authorization: `Bearer ${value}` } });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(
        expect.objectContaining({ error: expect.objectContaining({ code: "unauthenticated" }) }),
      );
    }
  });

  it("rejects verified tokens with missing tenant claims or roles with 403", async () => {
    const { app } = setup();
    for (const claims of [{ organizationId: undefined }, { roles: undefined }, { sub: undefined }]) {
      const response = await app.request("/v1/cases", {
        headers: { authorization: `Bearer ${token("org-a", ["patient"], { claims })}` },
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(
        expect.objectContaining({ error: expect.objectContaining({ code: "tenant_context_required" }) }),
      );
    }
  });

  it("denies cross-tenant reads, writes, deletes, approvals, exports and lists", async () => {
    const { app } = setup();
    const record = makeSyntheticCase();
    expect((await app.request("/v1/cases", { method: "POST", headers: headers(), body: JSON.stringify(record) })).status).toBe(201);

    const cross = headers("org-b");
    expect((await app.request(`/v1/cases/${record.id}`, { headers: cross })).status).toBe(403);
    expect((await app.request(`/v1/cases/${record.id}/fhir`, { headers: cross })).status).toBe(403);
    expect((await app.request(`/v1/cases/${record.id}`, { method: "DELETE", headers: cross })).status).toBe(403);
    expect((await app.request(`/v1/cases/${record.id}/approve`, { method: "POST", headers: cross, body: "{}" })).status).toBe(403);
    expect(
      (await app.request("/v1/cases", { method: "POST", headers: cross, body: JSON.stringify(record) })).status,
    ).toBe(403);
    const list = await app.request("/v1/cases", { headers: cross });
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ items: [] });
    expect((await app.request(`/v1/cases/${record.id}`, { headers: headers() })).status).toBe(200);
  });

  it("uses verified claims instead of spoofed raw organization and role headers", async () => {
    const { app } = setup();
    const record = makeSyntheticCase();
    await app.request("/v1/cases", { method: "POST", headers: headers(), body: JSON.stringify(record) });

    const response = await app.request(`/v1/cases/${record.id}`, {
      headers: {
        authorization: `Bearer ${token()}`,
        "X-Organization-Id": "org-b",
        "X-Tenant-Roles": "org_admin",
      },
    });
    expect(response.status).toBe(200);
  });

  it("denies support_readonly writes and patient approvals", async () => {
    const { app } = setup();
    const readonlyWrite = await app.request("/v1/cases", {
      method: "POST",
      headers: headers("org-a", "support_readonly"),
      body: JSON.stringify(makeSyntheticCase()),
    });
    expect(readonlyWrite.status).toBe(403);
    expect(await readonlyWrite.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "tenant_access_denied" }) }),
    );

    const record = makeSyntheticCase(createCaseId());
    await app.request("/v1/cases", { method: "POST", headers: headers(), body: JSON.stringify(record) });
    const approval = await app.request(`/v1/cases/${record.id}/approve`, {
      method: "POST",
      headers: headers(),
      body: "{}",
    });
    expect(approval.status).toBe(403);
  });

  it("preserves the synthetic demo tenant without accepting another tenant", async () => {
    const app = createApp({ demoMode: true }, { store: new MemoryCaseStore() });
    const record = makeSyntheticCase(createCaseId());
    const response = await app.request("/v1/cases", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Organization-Id": "org-other",
        "X-Tenant-Roles": "patient",
      },
      body: JSON.stringify(record),
    });
    expect(response.status).toBe(201);
    const read = await app.request(`/v1/cases/${record.id}`, {
      headers: { "X-Organization-Id": "org-other", "X-Tenant-Roles": "patient" },
    });
    expect(read.status).toBe(200);
  });

  it("denies SCIM to non-admin tenants and reports unconfigured to an org_admin", async () => {
    const { app } = setup();

    const patientList = await app.request("/v1/scim/v2/Users", { headers: headers("org-a", "patient") });
    expect(patientList.status).toBe(403);
    expect(await patientList.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "tenant_access_denied" }) }),
    );

    const clinicianList = await app.request("/v1/scim/v2/Users", { headers: headers("org-a", "clinician") });
    expect(clinicianList.status).toBe(403);

    const adminList = await app.request("/v1/scim/v2/Users", { headers: headers("org-a", "org_admin") });
    expect(adminList.status).toBe(503);
    expect(await adminList.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "provider_unconfigured" }) }),
    );

    expect((await app.request("/v1/scim/v2/Users")).status).toBe(401);
  });

  it("isolates SCIM provisioning to the verified tenant of each org_admin", async () => {
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET },
      { store: new MemoryCaseStore(), scimDirectory: new InMemoryScimUserDirectory() },
    );
    const adminA = headers("org-a", "org_admin");

    const created = await app.request("/v1/scim/v2/Users", {
      method: "POST",
      headers: adminA,
      body: JSON.stringify({
        userName: "dr.sharma@hospital.org",
        emails: [{ value: "dr.sharma@hospital.org", primary: true }],
        roles: [{ value: "clinician", primary: true }],
        active: true,
      }),
    });
    expect(created.status).toBe(201);
    const provisioned = (await created.json()) as { id: string };

    const listB = await app.request("/v1/scim/v2/Users", { headers: headers("org-b", "org_admin") });
    expect(listB.status).toBe(200);
    expect(await listB.json()).toMatchObject({ totalResults: 0 });

    const crossRead = await app.request(`/v1/scim/v2/Users/${provisioned.id}`, {
      headers: headers("org-b", "org_admin"),
    });
    expect(crossRead.status).toBe(404);

    const patientList = await app.request("/v1/scim/v2/Users", { headers: headers("org-a", "patient") });
    expect(patientList.status).toBe(403);
  });
});
