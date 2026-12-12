import { describe, expect, it } from "vitest";
import {
  CaseAccessRecord,
  assertBreakGlass,
  canAccessCase,
  type CaseAccessRecord as CaseAccess,
} from "../../src/case-access/index.js";
import type { TenantAction, TenantContext, TenantRole } from "../../src/tenant.js";

const ORG_A = "org-alpha";
const ORG_B = "org-beta";
const CASE_A = "9b2f6c1e-3a4d-4b5c-8d6e-1f2a3b4c5d6e";
const CASE_B = "1c4e8a20-5b6d-4e7f-9a0b-2c3d4e5f6a7b";
const PATIENT = "subject-patient";
const CAREGIVER = "subject-caregiver";
const CLINICIAN = "subject-clinician";
const OTHER = "subject-other";

function context(
  roles: TenantRole[],
  options: { organizationId?: string; subjectId?: string } = {},
): TenantContext {
  return {
    organizationId: options.organizationId ?? ORG_A,
    subjectId: options.subjectId ?? PATIENT,
    roles,
    demo: false,
  };
}

function record(overrides: Partial<CaseAccess> = {}): CaseAccess {
  return {
    caseId: CASE_A,
    organizationId: ORG_A,
    subjectId: PATIENT,
    ...overrides,
  };
}

describe("case binding", () => {
  it("lets a patient read and write their own case", () => {
    expect(canAccessCase(context(["patient"]), record(), "case_read")).toMatchObject({
      allowed: true,
      reason: "allowed",
    });
    expect(canAccessCase(context(["patient"]), record(), "case_write").allowed).toBe(true);
  });

  it("lets a caregiver reach only the bound case", () => {
    expect(canAccessCase(context(["caregiver"]), record(), "case_read").allowed).toBe(true);
    expect(canAccessCase(context(["caregiver"]), record({ caseId: CASE_B, subjectId: OTHER }), "case_read")).toEqual({
      allowed: false,
      action: "case_read",
      reason: "case_not_bound",
      breakGlass: false,
    });
  });

  it("requires a proxy context to carry the case subject, since the record has no proxy binding", () => {
    expect(canAccessCase(context(["caregiver"], { subjectId: CAREGIVER }), record(), "case_read")).toMatchObject({
      allowed: false,
      reason: "case_not_bound",
    });
  });

  it("denies the same-organization sibling case to a patient", () => {
    const sibling = record({ caseId: CASE_B, subjectId: OTHER });
    expect(canAccessCase(context(["patient"]), sibling, "case_read")).toEqual({
      allowed: false,
      action: "case_read",
      reason: "case_not_bound",
      breakGlass: false,
    });
  });

  it("lets an assigned clinician read and write, and denies an unassigned one", () => {
    const assigned = record({ assignedClinicianId: CLINICIAN });
    expect(
      canAccessCase(context(["clinician"], { subjectId: CLINICIAN }), assigned, "case_read").allowed,
    ).toBe(true);
    expect(
      canAccessCase(context(["clinician"], { subjectId: CLINICIAN }), assigned, "clinician_approval").allowed,
    ).toBe(true);
    expect(canAccessCase(context(["clinician"], { subjectId: OTHER }), assigned, "case_read")).toMatchObject({
      allowed: false,
      reason: "case_not_bound",
    });
  });

  it("keeps support_readonly read-only", () => {
    const support = context(["support_readonly"], { subjectId: OTHER });
    expect(canAccessCase(support, record(), "case_read").allowed).toBe(true);
    expect(canAccessCase(support, record(), "audit_access").allowed).toBe(true);
    expect(canAccessCase(support, record(), "case_write")).toMatchObject({
      allowed: false,
      reason: "write_denied",
    });
    expect(canAccessCase(support, record(), "delete")).toMatchObject({ allowed: false, reason: "write_denied" });
  });

  it("does not give an administrator clinical write without assignment", () => {
    const admin = context(["org_admin"], { subjectId: OTHER });
    expect(canAccessCase(admin, record(), "case_read").allowed).toBe(true);
    expect(canAccessCase(admin, record(), "export").allowed).toBe(true);
    expect(canAccessCase(admin, record(), "clinician_approval")).toMatchObject({
      allowed: false,
      reason: "role_denied",
    });
    expect(canAccessCase(admin, record({ assignedClinicianId: OTHER }), "clinician_approval").allowed).toBe(true);
  });

  it("denies clinical approval to a patient even on their own case", () => {
    expect(canAccessCase(context(["patient"]), record(), "clinician_approval")).toMatchObject({
      allowed: false,
      reason: "role_denied",
    });
  });
});

describe("cross-tenant access", () => {
  const actions: TenantAction[] = ["case_read", "case_write", "clinician_approval", "export", "delete"];
  const roles: TenantRole[] = ["patient", "caregiver", "clinician", "org_admin", "support_readonly"];

  it("denies every role and action across organizations", () => {
    for (const role of roles) {
      for (const action of actions) {
        const decision = canAccessCase(
          context([role], { organizationId: ORG_B, subjectId: role === "clinician" ? CLINICIAN : PATIENT }),
          record({ assignedClinicianId: CLINICIAN }),
          action,
        );
        expect(decision, `${role} ${action}`).toMatchObject({ allowed: false, reason: "cross_tenant" });
      }
    }
  });

  it("cannot be rescued by a valid break-glass claim", () => {
    const decision = canAccessCase(
      context(["clinician"], { organizationId: ORG_B, subjectId: CLINICIAN }),
      record(),
      "case_read",
      { breakGlass: true, breakGlassReason: "emergency" },
    );
    expect(decision).toMatchObject({ allowed: false, reason: "cross_tenant", breakGlass: false });
  });
});

describe("break glass", () => {
  const unassigned = () => context(["clinician"], { subjectId: CLINICIAN });

  it("accepts only boolean true with a non-empty reason", () => {
    expect(assertBreakGlass(true, "emergency")).toEqual({ ok: true, access: "read_only", temporary: true });
    expect(assertBreakGlass(true, "  emergency  ").ok).toBe(true);
    for (const value of [false, "true", 1, {}, [], null, undefined]) {
      expect(assertBreakGlass(value, "emergency"), String(value)).toEqual({
        ok: false,
        code: "break_glass_invalid",
      });
    }
    for (const reason of ["", "   ", 1, true, null, undefined, {}]) {
      expect(assertBreakGlass(true, reason), String(reason)).toEqual({ ok: false, code: "break_glass_invalid" });
    }
  });

  it("denies a string or number claim at the case boundary", () => {
    expect(canAccessCase(unassigned(), record(), "case_read", { breakGlass: "true", breakGlassReason: "x" })).toMatchObject(
      { allowed: false, reason: "break_glass_invalid" },
    );
    expect(canAccessCase(unassigned(), record(), "case_read", { breakGlass: 1, breakGlassReason: "x" })).toMatchObject({
      allowed: false,
      reason: "break_glass_invalid",
    });
    expect(canAccessCase(unassigned(), record(), "case_read", { breakGlass: true })).toMatchObject({
      allowed: false,
      reason: "break_glass_invalid",
    });
  });

  it("grants temporary read only when valid", () => {
    const decision = canAccessCase(unassigned(), record(), "case_read", {
      breakGlass: true,
      breakGlassReason: "patient unconscious",
    });
    expect(decision).toEqual({ allowed: true, action: "case_read", reason: "allowed", breakGlass: true });

    const write = canAccessCase(unassigned(), record(), "case_write", {
      breakGlass: true,
      breakGlassReason: "patient unconscious",
    });
    expect(write.allowed).toBe(false);
    expect(write.breakGlass).toBe(false);
  });

  it("does not let a patient-only context use the staff escalation", () => {
    expect(
      canAccessCase(context(["patient"]), record({ subjectId: OTHER }), "case_read", {
        breakGlass: true,
        breakGlassReason: "curious",
      }),
    ).toMatchObject({ allowed: false, reason: "case_not_bound" });
  });

  it("does not let break glass grant support_access or audit_access", () => {
    const support = context(["support_readonly"], { subjectId: OTHER });
    expect(canAccessCase(support, record(), "support_access")).toMatchObject({
      allowed: false,
      reason: "role_denied",
    });
    // Break glass is restricted to `case_read`; it never reaches audit or support actions.
    expect(
      canAccessCase(support, record(), "support_access", { breakGlass: true, breakGlassReason: "ticket 42" }),
    ).toMatchObject({ allowed: false, breakGlass: false });
    expect(
      canAccessCase(unassigned(), record(), "audit_access", { breakGlass: true, breakGlassReason: "emergency" }),
    ).toMatchObject({ allowed: false, breakGlass: false });
    expect(
      canAccessCase(support, record(), "support_access", { breakGlass: "yes", breakGlassReason: "ticket 42" }),
    ).toMatchObject({ allowed: false, reason: "break_glass_invalid" });
  });
});

describe("fail-closed recorded access", () => {
  const withoutSubject = (): CaseAccess => ({ caseId: CASE_A, organizationId: ORG_A });

  it("denies every normal grant when no subject was recorded", () => {
    const orphan = withoutSubject();
    for (const [role, subjectId] of [
      ["patient", PATIENT],
      ["caregiver", PATIENT],
      ["clinician", CLINICIAN],
      ["org_admin", OTHER],
      ["support_readonly", OTHER],
    ] as const) {
      const ctx = context([role], { subjectId });
      const assignedOrphan = { ...orphan, assignedClinicianId: subjectId };
      expect(canAccessCase(ctx, assignedOrphan, "case_read"), role).toMatchObject({ allowed: false });
      expect(canAccessCase(ctx, assignedOrphan, "case_write"), role).toMatchObject({ allowed: false });
    }
  });

  it("denies an unassigned clinician read, approval and delete", () => {
    const clinician = context(["clinician"], { subjectId: CLINICIAN });
    for (const action of ["case_read", "clinician_approval", "delete"] as const) {
      expect(canAccessCase(clinician, record(), action), action).toMatchObject({ allowed: false });
    }
  });

  it("still allows an audited break-glass case_read of a subject-less case, and nothing else", () => {
    const clinician = context(["clinician"], { subjectId: CLINICIAN });
    expect(
      canAccessCase(clinician, withoutSubject(), "case_read", { breakGlass: true, breakGlassReason: "emergency" }),
    ).toEqual({ allowed: true, action: "case_read", reason: "allowed", breakGlass: true });
    expect(
      canAccessCase(clinician, withoutSubject(), "audit_access", { breakGlass: true, breakGlassReason: "emergency" }),
    ).toMatchObject({ allowed: false, breakGlass: false });
  });
});

describe("CaseAccessRecord schema", () => {
  it("accepts the minimal record and rejects unknown or malformed fields", () => {
    expect(CaseAccessRecord.safeParse(record()).success).toBe(true);
    expect(CaseAccessRecord.safeParse({ caseId: CASE_A, organizationId: ORG_A }).success).toBe(true);
    expect(CaseAccessRecord.safeParse(record({ assignedClinicianId: CLINICIAN })).success).toBe(true);
    expect(CaseAccessRecord.safeParse({ ...record(), extra: "x" }).success).toBe(false);
    expect(CaseAccessRecord.safeParse(record({ organizationId: "A" })).success).toBe(false);
    expect(CaseAccessRecord.safeParse(record({ caseId: "not-a-uuid" })).success).toBe(false);
  });
});

describe("demo capability within the case binding", () => {
  const demoContext = (capabilities: TenantContext["demoCapabilities"]): TenantContext => ({
    organizationId: ORG_A,
    subjectId: PATIENT,
    roles: ["support_readonly"],
    demo: true,
    demoCapabilities: capabilities,
  });

  it("lets an explicit server-granted demo capability write only the bound case", () => {
    expect(canAccessCase(demoContext(["case_write"]), record(), "case_write")).toMatchObject({
      allowed: true,
      reason: "allowed",
    });
    // Bound to its own case only: the capability never reaches a sibling case.
    expect(
      canAccessCase(demoContext(["case_write"]), record({ caseId: CASE_B, subjectId: OTHER }), "case_write"),
    ).toMatchObject({ allowed: false, reason: "case_not_bound" });
  });

  it("denies a demo write the server did not grant, and any live-context capability", () => {
    expect(canAccessCase(demoContext([]), record(), "case_write").allowed).toBe(false);
    const live = { ...demoContext(["case_write"]), demo: false, roles: ["support_readonly"] as TenantRole[] };
    expect(canAccessCase(live, record(), "case_write").allowed).toBe(false);
  });
});
