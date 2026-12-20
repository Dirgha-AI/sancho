import { TenantRole, createCaseId, type TenantAction } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { API_ROUTE_MATRIX, rolesAllowedFor } from "../src/middleware/role-matrix.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

const SECRET = ["synthetic", "jwt", "secret", "fixture"].join("-");

function token(role: TenantRole, subjectId = `subject-${role}`): string {
  return signJwtForTests({
    secret: SECRET,
    organizationId: "org-a",
    subjectId,
    roles: [role],
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  });
}

function headers(role: TenantRole, subjectId = `subject-${role}`): HeadersInit {
  return { "content-type": "application/json", authorization: `Bearer ${token(role, subjectId)}` };
}

function setup() {
  const store = new MemoryCaseStore();
  const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store });
  return { app, store };
}

async function createCaseAs(app: ReturnType<typeof createApp>, role: TenantRole, subjectId = `subject-${role}`) {
  const record = makeSyntheticCase();
  const response = await app.request("/v1/cases", {
    method: "POST",
    headers: headers(role, subjectId),
    body: JSON.stringify(record),
  });
  return { response, record };
}

describe("RBAC role matrix (pure policy)", () => {
  it("maps every tenant action to the documented role set", () => {
    expect(rolesAllowedFor("case_write")).toEqual(["patient", "caregiver", "clinician", "org_admin"]);
    expect(rolesAllowedFor("case_read")).toEqual(["patient", "caregiver", "clinician", "org_admin", "support_readonly"]);
    expect(rolesAllowedFor("export")).toEqual(["patient", "caregiver", "clinician", "org_admin", "regulator"]);
    expect(rolesAllowedFor("delete")).toEqual(["patient", "caregiver", "clinician", "org_admin"]);
    expect(rolesAllowedFor("clinician_approval")).toEqual(["clinician", "org_admin"]);
    expect(rolesAllowedFor("reminder_creation")).toEqual(["clinician", "org_admin"]);
    expect(rolesAllowedFor("audit_access")).toEqual(["clinician", "org_admin", "support_readonly", "regulator", "developer"]);
    expect(rolesAllowedFor("support_access")).toEqual([]);
    for (const role of TenantRole.options) {
      expect(rolesAllowedFor("audit_access").length).toBeGreaterThan(0);
      expect(role).toBeTruthy();
    }
  });

  it("documents a complete route matrix with valid actions", () => {
    const actions = new Set<TenantAction>([
      "case_read", "case_write", "clinician_approval", "reminder_creation", "export", "delete", "support_access", "audit_access",
    ]);
    const keys = API_ROUTE_MATRIX.map((rule) => `${rule.method} ${rule.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const rule of API_ROUTE_MATRIX) {
      if (rule.gate === "tenant_action") expect(actions.has(rule.action!), `${rule.method} ${rule.path}`).toBe(true);
      if (rule.gate === "trace_role") expect(rule.action).toBe("audit_access");
    }
  });
});

describe("RBAC role matrix enforcement on API routes", () => {
  it("enforces case create/read/export/delete per role", async () => {
    const { app } = setup();
    for (const role of ["patient", "caregiver", "clinician", "org_admin"] as const) {
      const { response } = await createCaseAs(app, role);
      expect(response.status, `create as ${role}`).toBe(201);
    }
    for (const role of ["support_readonly", "regulator", "developer"] as const) {
      const { response } = await createCaseAs(app, role);
      expect(response.status, `create as ${role}`).toBe(403);
      expect(await response.json()).toEqual(
        expect.objectContaining({ error: expect.objectContaining({ code: "tenant_access_denied" }) }),
      );
    }

    const { record } = await createCaseAs(app, "patient", "patient-1");
    // Read: owner, support_readonly and org_admin allowed; unbound roles 404; no-case_read roles 403.
    expect((await app.request(`/v1/cases/${record.id}`, { headers: headers("patient", "patient-1") })).status).toBe(200);
    expect((await app.request(`/v1/cases/${record.id}`, { headers: headers("support_readonly") })).status).toBe(200);
    expect((await app.request(`/v1/cases/${record.id}`, { headers: headers("org_admin") })).status).toBe(200);
    // Clinician/org_admin/support_readonly keep tenant-wide read; caregivers stay subject-bound.
    expect((await app.request(`/v1/cases/${record.id}`, { headers: headers("clinician", "clin-other") })).status).toBe(200);
    expect((await app.request(`/v1/cases/${record.id}`, { headers: headers("caregiver", "cg-other") })).status).toBe(404);
    for (const role of ["regulator", "developer"] as const) {
      const denied = await app.request(`/v1/cases/${record.id}`, { headers: headers(role) });
      expect(denied.status, `read as ${role}`).toBe(403);
      expect(await denied.json()).toEqual(
        expect.objectContaining({ error: expect.objectContaining({ code: "tenant_access_denied" }) }),
      );
    }

    // Export (FHIR): owner allowed; support_readonly/regulator/developer denied.
    expect((await app.request(`/v1/cases/${record.id}/fhir`, { headers: headers("patient", "patient-1") })).status).toBe(200);
    for (const role of ["support_readonly", "regulator", "developer"] as const) {
      const denied = await app.request(`/v1/cases/${record.id}/fhir`, { headers: headers(role) });
      // support_readonly/developer lack the export action (403); regulator is subject-bound (404).
      expect([403, 404], `export as ${role}`).toContain(denied.status);
    }

    // Delete: only owner/clinical roles with delete; support/regulator/developer denied.
    for (const role of ["support_readonly", "regulator", "developer"] as const) {
      const denied = await app.request(`/v1/cases/${record.id}`, { method: "DELETE", headers: headers(role) });
      expect(denied.status, `delete as ${role}`).toBe(403);
    }
    expect((await app.request(`/v1/cases/${record.id}`, {
      method: "DELETE",
      headers: headers("patient", "patient-1"),
    })).status).toBe(204);
  });

  it("enforces family, appointments, deletion register, shared summary and trace-role gates", async () => {
    const { app } = setup();
    const { record } = await createCaseAs(app, "patient", "patient-1");

    // Family writes require case_write; reads require case_read.
    for (const role of ["patient", "clinician"] as const) {
      const created = await app.request("/v1/family/members", {
        method: "POST",
        headers: headers(role),
        body: JSON.stringify({ subjectId: "synthetic-member", relation: "spouse", displayName: "Synthetic Member" }),
      });
      expect(created.status, `family write as ${role}`).toBe(201);
    }
    for (const role of ["support_readonly", "regulator", "developer"] as const) {
      const denied = await app.request("/v1/family/members", {
        method: "POST",
        headers: headers(role),
        body: JSON.stringify({ subjectId: "synthetic-member", relation: "spouse", displayName: "Synthetic Member" }),
      });
      expect(denied.status, `family write as ${role}`).toBe(403);
    }
    expect((await app.request("/v1/family", { headers: headers("support_readonly") })).status).toBe(200);
    expect((await app.request("/v1/family", { headers: headers("regulator") })).status).toBe(403);

    // Appointments: write = case_write, read = case_read.
    const slot = {
      patientSubjectId: "patient-1",
      startsAt: "2026-12-20T09:00:00.000Z",
      endsAt: "2026-12-20T09:30:00.000Z",
    };
    expect((await app.request("/v1/appointments", {
      method: "POST",
      headers: headers("patient", "patient-1"),
      body: JSON.stringify(slot),
    })).status).toBe(201);
    for (const role of ["support_readonly", "regulator", "developer"] as const) {
      expect((await app.request("/v1/appointments", {
        method: "POST",
        headers: headers(role),
        body: JSON.stringify(slot),
      })).status, `appointment write as ${role}`).toBe(403);
    }
    expect((await app.request("/v1/appointments", { headers: headers("support_readonly") })).status).toBe(200);
    expect((await app.request("/v1/appointments", { headers: headers("regulator") })).status).toBe(403);

    // Deletion register requires delete.
    expect((await app.request("/v1/deletion-requests", { headers: headers("patient", "patient-1") })).status).toBe(200);
    for (const role of ["support_readonly", "regulator", "developer"] as const) {
      expect((await app.request("/v1/deletion-requests", { headers: headers(role) })).status).toBe(403);
    }

    // Shared summary requires case_read before grant lookup.
    expect((await app.request("/v1/shared/summary-for/synthetic-x?grantId=synthetic-grant", {
      headers: headers("patient", "patient-1"),
    })).status).toBe(404);
    for (const role of ["regulator", "developer"] as const) {
      expect((await app.request("/v1/shared/summary-for/synthetic-x?grantId=synthetic-grant", {
        headers: headers(role),
      })).status).toBe(403);
    }

    // Dual-surface trace/bundle require regulator or developer; audit mode_entered stays authenticated-only.
    for (const role of ["regulator", "developer"] as const) {
      expect((await app.request("/v1/regulator/trace?caseRefHash=synthetic:case-ref-1", {
        headers: headers(role),
      })).status, `trace as ${role}`).toBe(200);
    }
    for (const role of ["patient", "clinician", "org_admin", "support_readonly"] as const) {
      expect((await app.request("/v1/regulator/trace?caseRefHash=synthetic:case-ref-1", {
        headers: headers(role),
      })).status, `trace as ${role}`).toBe(403);
    }
    for (const role of TenantRole.options) {
      expect((await app.request("/v1/audit/events", {
        method: "POST",
        headers: headers(role),
        body: JSON.stringify({ type: "mode_entered", surface: "developer", ts: "2026-12-19T09:00:00.000Z" }),
      })).status, `audit event as ${role}`).toBe(200);
    }
    // Ensure the fixture case id is valid (no accidental leftover mutation).
    expect(createCaseId()).toMatch(/^[0-9a-f-]{36}$/);
    expect(record.id).toBeTruthy();
  });
});
