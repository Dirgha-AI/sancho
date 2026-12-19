import {
  TenantRole,
  authorizeTenantAction,
  type TenantAction,
  type TenantContext,
} from "@sancho/core";

/**
 * Documented API route -> tenant-action matrix. The source of truth for role
 * permissions remains `packages/core/src/tenant.ts` (`authorizeTenantAction`);
 * this table records which route groups enforce which action (or the narrow
 * dual-surface trace role gate / authenticated-only contract).
 */
export interface ApiRouteRule {
  readonly method: string;
  readonly path: string;
  readonly gate: "tenant_action" | "trace_role" | "authenticated" | "public";
  readonly action?: TenantAction;
  readonly notes?: string;
}

export const API_ROUTE_MATRIX: readonly ApiRouteRule[] = [
  { method: "POST", path: "/v1/cases", gate: "tenant_action", action: "case_write" },
  { method: "GET", path: "/v1/cases", gate: "tenant_action", action: "case_read" },
  { method: "GET", path: "/v1/cases/:id", gate: "tenant_action", action: "case_read", notes: "subject/assignment binding" },
  { method: "GET", path: "/v1/cases/:id/receipt", gate: "tenant_action", action: "case_read" },
  { method: "GET", path: "/v1/cases/:id/fhir", gate: "tenant_action", action: "export" },
  { method: "DELETE", path: "/v1/cases/:id", gate: "tenant_action", action: "delete" },
  { method: "POST", path: "/v1/cases/:id/approve", gate: "tenant_action", action: "clinician_approval" },
  { method: "POST", path: "/v1/cases/:id/consultation", gate: "tenant_action", action: "case_write" },
  { method: "POST", path: "/v1/cases/:id/deletion-requests", gate: "tenant_action", action: "delete" },
  { method: "GET", path: "/v1/cases/:id/deletion-requests", gate: "tenant_action", action: "delete" },
  { method: "POST", path: "/v1/cases/:id/deletion-requests/:deletionId/verify", gate: "tenant_action", action: "delete" },
  { method: "GET", path: "/v1/deletion-requests", gate: "tenant_action", action: "delete" },
  { method: "POST", path: "/v1/deletion-requests/:deletionId/verify", gate: "tenant_action", action: "delete" },
  { method: "POST", path: "/v1/appointments", gate: "tenant_action", action: "case_write" },
  { method: "GET", path: "/v1/appointments", gate: "tenant_action", action: "case_read" },
  { method: "GET", path: "/v1/appointments/:id", gate: "tenant_action", action: "case_read" },
  { method: "POST", path: "/v1/appointments/:id/reschedule", gate: "tenant_action", action: "case_write" },
  { method: "POST", path: "/v1/appointments/:id/cancel", gate: "tenant_action", action: "case_write" },
  { method: "POST", path: "/v1/family/members", gate: "tenant_action", action: "case_write" },
  { method: "GET", path: "/v1/family", gate: "tenant_action", action: "case_read" },
  { method: "GET", path: "/v1/family/grants", gate: "tenant_action", action: "case_read" },
  { method: "POST", path: "/v1/family/grants", gate: "tenant_action", action: "case_write" },
  { method: "POST", path: "/v1/family/grants/revoke-all", gate: "tenant_action", action: "case_write" },
  { method: "POST", path: "/v1/family/grants/:id/revoke", gate: "tenant_action", action: "case_write" },
  { method: "GET", path: "/v1/family/who-viewed", gate: "tenant_action", action: "case_read" },
  { method: "GET", path: "/v1/me/contribute-optins", gate: "tenant_action", action: "case_read" },
  { method: "PUT", path: "/v1/me/contribute-optins", gate: "tenant_action", action: "case_write" },
  { method: "GET", path: "/v1/shared/summary-for/:granteeId", gate: "tenant_action", action: "case_read" },
  { method: "POST", path: "/v1/research/briefs", gate: "tenant_action", action: "case_read" },
  { method: "POST", path: "/v1/lab/brief", gate: "tenant_action", action: "case_read" },
  { method: "GET", path: "/v1/lab/boards/:boardId", gate: "tenant_action", action: "case_read" },
  { method: "POST", path: "/v1/crew/run", gate: "tenant_action", action: "case_write" },
  { method: "POST", path: "/v1/voice/session", gate: "tenant_action", action: "case_write" },
  { method: "GET", path: "/v1/voice/status", gate: "authenticated" },
  { method: "GET", path: "/v1/regulator/trace", gate: "trace_role", action: "audit_access", notes: "regulator or developer only" },
  { method: "POST", path: "/v1/regulator/bundle", gate: "trace_role", action: "audit_access", notes: "regulator or developer only" },
  { method: "POST", path: "/v1/audit/events", gate: "authenticated", notes: "trace_shown client POST is 410; trace_hidden requires trace role" },
  { method: "POST", path: "/v1/auth/mfa/enroll", gate: "authenticated" },
  { method: "POST", path: "/v1/auth/mfa/verify", gate: "authenticated" },
  { method: "POST", path: "/v1/auth/mfa/step-up", gate: "authenticated" },
  { method: "GET", path: "/v1/auth/mfa/status", gate: "authenticated" },
  { method: "GET", path: "/v1/auth/config", gate: "public" },
  { method: "GET", path: "/v1/auth/login", gate: "public" },
  { method: "GET", path: "/v1/auth/callback", gate: "public" },
  { method: "POST", path: "/v1/auth/logout", gate: "public" },
  { method: "GET", path: "/v1/auth/session", gate: "public", notes: "cookie-authenticated session lookup" },
];

/** Roles allowed a tenant action under the pure policy (same org, non-demo context). */
export function rolesAllowedFor(action: TenantAction): readonly TenantRole[] {
  return TenantRole.options.filter((role) => {
    const context: TenantContext = {
      organizationId: "org-a",
      subjectId: "synthetic-subject",
      roles: [role],
      demo: false,
    };
    return authorizeTenantAction(context, action, "org-a").allowed;
  });
}
