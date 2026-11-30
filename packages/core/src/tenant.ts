import { z } from "zod";
import { IsoInstant, NonEmpty, UuidV4 } from "./case/primitives.js";

/** Opaque organization identifier. Identity providers own its assignment and lifecycle. */
export const OrganizationId = z.string().regex(/^[a-z0-9][a-z0-9_-]{2,127}$/, "invalid organization ID");
export type OrganizationId = z.infer<typeof OrganizationId>;

export const TenantRole = z.enum(["patient", "caregiver", "clinician", "org_admin", "support_readonly"]);
export type TenantRole = z.infer<typeof TenantRole>;

export const TenantContext = z.strictObject({
  organizationId: OrganizationId,
  subjectId: NonEmpty,
  roles: z.array(TenantRole).min(1),
  /** This flag identifies the local synthetic harness, never an authenticated production principal. */
  demo: z.boolean(),
});
export type TenantContext = z.infer<typeof TenantContext>;

export const TenantAction = z.enum([
  "case_read",
  "case_write",
  "clinician_approval",
  "reminder_creation",
  "export",
  "delete",
  "support_access",
  "audit_access",
]);
export type TenantAction = z.infer<typeof TenantAction>;

export const BreakGlassEvent = z.strictObject({
  id: UuidV4,
  organizationId: OrganizationId,
  actorId: NonEmpty,
  targetCaseId: UuidV4,
  reason: NonEmpty,
  approvedBy: NonEmpty,
  atISO: IsoInstant,
  action: z.literal("break_glass_access"),
});
export type BreakGlassEvent = z.infer<typeof BreakGlassEvent>;

export interface AuthorizationDecision {
  readonly allowed: boolean;
  readonly action: TenantAction;
  readonly reason: "allowed" | "missing_role" | "cross_tenant" | "break_glass_required";
}

const ROLE_ACTIONS: Readonly<Record<TenantRole, readonly TenantAction[]>> = {
  patient: ["case_read", "case_write", "export", "delete"],
  caregiver: ["case_read", "case_write", "export", "delete"],
  clinician: ["case_read", "case_write", "clinician_approval", "reminder_creation", "export", "delete", "audit_access"],
  org_admin: ["case_read", "case_write", "clinician_approval", "reminder_creation", "export", "delete", "audit_access"],
  support_readonly: ["case_read", "audit_access"],
};

/** Pure policy contract. It does not authenticate the subject or perform a break-glass escalation. */
export function authorizeTenantAction(
  context: TenantContext,
  action: TenantAction,
  resourceOrganizationId: OrganizationId,
  breakGlass = false,
): AuthorizationDecision {
  if (context.organizationId !== resourceOrganizationId) {
    return { allowed: false, action, reason: "cross_tenant" };
  }
  if (context.roles.some((role) => ROLE_ACTIONS[role].includes(action))) {
    return { allowed: true, action, reason: "allowed" };
  }
  if (action === "support_access" && context.roles.includes("support_readonly") && breakGlass) {
    return { allowed: true, action, reason: "allowed" };
  }
  if (action === "support_access" && context.roles.includes("support_readonly")) {
    return { allowed: false, action, reason: "break_glass_required" };
  }
  return { allowed: false, action, reason: "missing_role" };
}

export const DEMO_ORGANIZATION_ID = "demo-synthetic-tenant" satisfies OrganizationId;
export const DEMO_TENANT_CONTEXT: TenantContext = {
  organizationId: DEMO_ORGANIZATION_ID,
  subjectId: "demo-synthetic-subject",
  roles: ["patient", "caregiver", "clinician", "org_admin"],
  demo: true,
};
