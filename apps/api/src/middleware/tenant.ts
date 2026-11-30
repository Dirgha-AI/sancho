import type { Context, Next } from "hono";
import {
  DEMO_TENANT_CONTEXT,
  OrganizationId,
  TenantContext,
  TenantRole,
  authorizeTenantAction,
  type TenantAction,
  type TenantContext as TenantContextType,
} from "@sancho/core";
import { ApiError } from "../errors.js";
import { verifyBearerJwt } from "./auth.js";

export interface TenantAuthOptions {
  readonly jwtSecret: string;
  readonly jwtIssuer: string;
  readonly now?: () => number;
}

/** Demo mode uses one synthetic tenant. Live mode accepts only verified JWT claims, never raw tenant headers. */
export function readTenantContext(
  c: Context,
  demoMode: boolean,
  auth: TenantAuthOptions,
): TenantContextType {
  if (demoMode) return DEMO_TENANT_CONTEXT;
  const claims = verifyBearerJwt(c, { secret: auth.jwtSecret, issuer: auth.jwtIssuer, now: auth.now });
  const parsed = TenantContext.safeParse({
    organizationId: claims.organizationId,
    subjectId: claims.sub,
    roles: claims.roles,
    demo: false,
  });
  if (!parsed.success) throw new ApiError("tenant_context_required", ["tenant"]);
  return parsed.data;
}

/** Middleware contract: every tenant route must carry a verified context outside demo mode. */
export function requireTenantContext(demoMode: boolean, auth: TenantAuthOptions) {
  return async (c: Context, next: Next): Promise<void | Response> => {
    readTenantContext(c, demoMode, auth);
    return next();
  };
}

export function requireTenantAction(
  context: TenantContextType,
  action: TenantAction,
  resourceOrganizationId: string,
): void {
  const organization = OrganizationId.safeParse(resourceOrganizationId);
  if (!organization.success) throw new ApiError("tenant_access_denied", ["tenant"]);
  const decision = authorizeTenantAction(context, action, organization.data);
  if (!decision.allowed) throw new ApiError("tenant_access_denied", ["tenant"]);
}

export function tenantCaseKey(organizationId: string, caseId: string): string {
  return `${organizationId}:${caseId}`;
}

export { TenantRole };
