import { describe, expect, it } from "vitest";
import {
  DEMO_ORGANIZATION_ID,
  DEMO_TENANT_CONTEXT,
  authorizeTenantAction,
  type TenantContext,
} from "../src/index.js";

const context = (organizationId: string, roles: TenantContext["roles"]): TenantContext => ({
  organizationId,
  subjectId: "synthetic-subject",
  roles,
  demo: false,
});

describe("E09 tenant authorization contract", () => {
  it("keeps demo mode on one explicit synthetic tenant", () => {
    expect(DEMO_TENANT_CONTEXT.organizationId).toBe(DEMO_ORGANIZATION_ID);
    expect(DEMO_TENANT_CONTEXT.demo).toBe(true);
  });

  it("denies every action when the resource belongs to another organization", () => {
    const actions = ["case_read", "case_write", "clinician_approval", "reminder_creation", "export", "delete", "support_access", "audit_access"] as const;
    for (const action of actions) {
      expect(authorizeTenantAction(context("org-a", ["org_admin"]), action, "org-b")).toEqual({
        allowed: false,
        action,
        reason: "cross_tenant",
      });
    }
  });

  it("makes support_readonly read-only and requires a separate break-glass path", () => {
    const support = context("org-a", ["support_readonly"]);
    expect(authorizeTenantAction(support, "case_read", "org-a").allowed).toBe(true);
    expect(authorizeTenantAction(support, "audit_access", "org-a").allowed).toBe(true);
    expect(authorizeTenantAction(support, "case_write", "org-a").allowed).toBe(false);
    expect(authorizeTenantAction(support, "delete", "org-a").allowed).toBe(false);
    expect(authorizeTenantAction(support, "support_access", "org-a").reason).toBe("break_glass_required");
    expect(authorizeTenantAction(support, "support_access", "org-a", true).allowed).toBe(true);
  });
});
